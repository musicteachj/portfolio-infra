export interface BootScriptOptions {
  clusterName: string
  /** May be a CDK token. It is only ever placed inside a shell string, never parsed here. */
  dataVolumeId: string
  region: string
}

const AGENT_CONFIG_PATH = '/opt/aws/amazon-cloudwatch-agent/etc/amazon-cloudwatch-agent.json'

/** What the CloudWatch agent publishes: mem_used_percent and disk_used_percent (InstanceId, path, fstype). */
export const cloudWatchAgentConfig = {
  // Explicitly root: a package-created host user (even the agent's own cwagent) could hold uid 999,
  // and the uid 999 IMDS block below must never hit the agent, which needs IMDS.
  agent: { metrics_collection_interval: 60, run_as_user: 'root' },
  metrics: {
    namespace: 'CWAgent',
    // A literal string: the agent substitutes the instance id itself.
    append_dimensions: { InstanceId: '${aws:InstanceId}' },
    metrics_collected: {
      mem: { measurement: ['mem_used_percent'] },
      disk: { measurement: ['used_percent'], resources: ['/', '/data'], drop_device: true },
    },
  },
}

// XFS labels hold at most 12 characters, so this must stay short.
export const DATA_VOLUME_LABEL = 'pfolio-data'

export const DATA_MOUNTED_ATTRIBUTE = 'data-mounted'
export const DATA_MOUNTED_VALUE = 'true'
const ATTR_LINE = `ECS_INSTANCE_ATTRIBUTES=${JSON.stringify({ [DATA_MOUNTED_ATTRIBUTE]: DATA_MOUNTED_VALUE })}`

const IPT = 'iptables -C DOCKER-USER -i docker+ -d 169.254.169.254/32 -j DROP || iptables -I DOCKER-USER 1 -i docker+ -d 169.254.169.254/32 -j DROP'

// Host-network containers (PostgreSQL) bypass DOCKER-USER, so they are blocked by uid instead.
// The postgres user inside the container is host uid 999 (there are no user namespaces).
const IPT_OUTPUT = 'iptables -C OUTPUT -d 169.254.169.254/32 -m owner --uid-owner 999 -j DROP || iptables -I OUTPUT 1 -d 169.254.169.254/32 -m owner --uid-owner 999 -j DROP'

/** Shell lines for the instance's user data. Each element is one line, run as root. */
export function bootScript(opts: BootScriptOptions): string[] {
  return [
    'set -euo pipefail',

    // ECS agent config, written whole so a re-run never duplicates lines.
    'mkdir -p /etc/ecs',
    "cat > /etc/ecs/ecs.config <<'ECSEOF'",
    `ECS_CLUSTER=${opts.clusterName}`,
    'ECS_ENABLE_TASK_IAM_ROLE=true',
    'ECS_ENABLE_TASK_IAM_ROLE_NETWORK_HOST=true',
    'ECS_CONTAINER_STOP_TIMEOUT=120s',
    // Nothing here needs a privileged container. This stops any task definition, including one a deploy role registers, from running privileged.
    'ECS_DISABLE_PRIVILEGED=true',
    'ECSEOF',

    // Installed first, before anything that can fail. Containers may not reach the instance metadata service. 169.254.170.2 (task credentials) is untouched.
    "cat > /etc/systemd/system/block-imds-from-containers.service <<'IMDSEOF'",
    '[Unit]',
    'Description=Block containers from the EC2 instance metadata service',
    'Before=ecs.service',
    'After=docker.service',
    'Requires=docker.service',
    '',
    '[Service]',
    'Type=oneshot',
    'RemainAfterExit=yes',
    `ExecStart=/bin/sh -c '${IPT}'`,
    `ExecStart=/bin/sh -c '${IPT_OUTPUT}'`,
    '',
    '[Install]',
    'WantedBy=multi-user.target',
    'IMDSEOF',
    'systemctl daemon-reload',
    'systemctl enable --now --no-block block-imds-from-containers.service',

    // The data volume. The id may be a token, so the dash is stripped in shell.
    `VOL_ID="${opts.dataVolumeId}"`,
    'DEV="/dev/disk/by-id/nvme-Amazon_Elastic_Block_Store_${VOL_ID//-/}"',
    'for i in $(seq 1 60); do [ -e "$DEV" ] && break; sleep 5; done',
    'if [ -e "$DEV" ]; then',
    // blkid -p exits 2 only when no signature is found: that is the one case where we format.
    '  rc=0; blkid -p "$DEV" >/dev/null 2>&1 || rc=$?',
    `  if [ "$rc" -eq 2 ]; then mkfs.xfs -L ${DATA_VOLUME_LABEL} "$DEV"; udevadm settle; fi`,
    '  if [ "$rc" -eq 0 ] || [ "$rc" -eq 2 ]; then',
    `    grep -q 'LABEL=${DATA_VOLUME_LABEL}' /etc/fstab || echo 'LABEL=${DATA_VOLUME_LABEL} /data xfs defaults,nofail 0 2' >> /etc/fstab`,
    '    mkdir -p /data',
    '    mountpoint -q /data || mount /data || true',
    '    if mountpoint -q /data; then',
    '      mkdir -p /data/postgres',
    '      chown 999:999 /data/postgres',
    '      chmod 700 /data/postgres',
    '      mkdir -p /data/folio/storage /data/folio/chroma',
    '      chown -R 10001:10001 /data/folio',
    // Only now may stateful tasks be placed here. The ECS agent may already be running, so restart it.
    `      grep -q '${DATA_MOUNTED_ATTRIBUTE}' /etc/ecs/ecs.config || echo '${ATTR_LINE}' >> /etc/ecs/ecs.config`,
    '      systemctl try-restart ecs --no-block || true',
    '    else',
    '      echo "ERROR: /data is not a mount point; skipping data folders and the data-mounted attribute" >&2',
    '    fi',
    '  else',
    '    echo "ERROR: blkid failed on $DEV (exit $rc); skipping format, mount, and data folders" >&2',
    '  fi',
    'else',
    '  echo "ERROR: data volume $DEV did not appear within 300 s; skipping format, mount, and data folders" >&2',
    'fi',

    // 2 GiB swap.
    '[ -e /swapfile ] || { dd if=/dev/zero of=/swapfile bs=1M count=2048 && chmod 600 /swapfile && mkswap /swapfile; }',
    'swapon --show=NAME --noheadings | grep -qx /swapfile || swapon /swapfile',
    "grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab",

    // Monitoring.
    'dnf install -y amazon-cloudwatch-agent',
    `cat > ${AGENT_CONFIG_PATH} <<'CWEOF'`,
    ...JSON.stringify(cloudWatchAgentConfig, null, 2).split('\n'),
    'CWEOF',
    `/opt/aws/amazon-cloudwatch-agent/bin/amazon-cloudwatch-agent-ctl -a fetch-config -m ec2 -s -c file:${AGENT_CONFIG_PATH}`,
  ]
}
