import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DATA_MOUNTED_ATTRIBUTE, DATA_VOLUME_LABEL, DATA_MOUNTED_VALUE, bootScript, cloudWatchAgentConfig } from '../lib/constructs/user-data'

const opts = { clusterName: 'portfolio', dataVolumeId: 'vol-0123456789abcdef0', region: 'us-east-1' }
const lines = bootScript(opts)
const script = lines.join('\n')

function agentJsonFromScript(): unknown {
  const start = lines.findIndex((l) => l.includes('amazon-cloudwatch-agent.json') && l.includes("<<'"))
  expect(start).toBeGreaterThanOrEqual(0)
  const marker = /<<'(\w+)'/.exec(lines[start])![1]
  const end = lines.findIndex((l, i) => i > start && l === marker)
  expect(end).toBeGreaterThan(start)
  return JSON.parse(lines.slice(start + 1, end).join('\n'))
}

function heredocBody(startMatch: string): string[] {
  const start = lines.findIndex((l) => l.includes(startMatch) && l.includes("<<'"))
  expect(start).toBeGreaterThanOrEqual(0)
  const marker = /<<'(\w+)'/.exec(lines[start])![1]
  const end = lines.findIndex((l, i) => i > start && l === marker)
  expect(end).toBeGreaterThan(start)
  return lines.slice(start + 1, end)
}

const SCRIPT_PATH = '/usr/local/sbin/portfolio-data-mounted-attribute'
const TRUE_LINE = `ECS_INSTANCE_ATTRIBUTES={"${DATA_MOUNTED_ATTRIBUTE}":"${DATA_MOUNTED_VALUE}"}`
const FALSE_LINE = `ECS_INSTANCE_ATTRIBUTES={"${DATA_MOUNTED_ATTRIBUTE}":"false"}`

describe('bootScript', () => {
  it('starts with strict mode', () => {
    expect(lines[0]).toBe('set -euo pipefail')
  })

  it('joins the cluster with task roles on', () => {
    expect(script).toContain('ECS_CLUSTER=portfolio')
    expect(script).toContain('ECS_ENABLE_TASK_IAM_ROLE=true')
    expect(script).toContain('ECS_ENABLE_TASK_IAM_ROLE_NETWORK_HOST=true')
    expect(script).toContain('ECS_CONTAINER_STOP_TIMEOUT=120s')
  })

  it('stops any task from running privileged', () => {
    expect(script).toContain('ECS_DISABLE_PRIVILEGED=true')
  })

  it('writes the ECS config whole so a re-run never duplicates lines', () => {
    expect(lines.some((l) => l.startsWith('cat > /etc/ecs/ecs.config'))).toBe(true)
    // The one-time grep-guarded append is gone: the attribute script owns that line.
    expect(lines.filter((l) => l.includes('>> /etc/ecs/ecs.config'))).toHaveLength(0)
    expect(script).not.toContain('grep -q \'data-mounted\'')
  })

  it('never formats a volume that already has a filesystem', () => {
    const mkfs = lines.filter((l) => l.includes('mkfs.xfs'))
    expect(mkfs).toHaveLength(1)
    // Only when blkid -p reports exactly "no signature" (exit 2).
    expect(mkfs[0]).toContain('if [ "$rc" -eq 2 ]')
    expect(script).toContain('rc=0; blkid -p "$DEV" >/dev/null 2>&1 || rc=$?')
    expect(mkfs[0]).not.toContain(' -f')
    expect(mkfs[0]).toContain('udevadm settle')
  })

  it('skips format and mount on an unexpected blkid failure', () => {
    expect(script).toContain('if [ "$rc" -eq 0 ] || [ "$rc" -eq 2 ]; then')
    expect(script).toContain('blkid failed on $DEV')
  })

  it('checks /data is a mount point before writing folders', () => {
    const check = lines.findIndex((l) => l.includes('mountpoint -q /data') && l.includes('if '))
    const first = lines.findIndex((l) => l.includes('/data/postgres'))
    expect(check).toBeGreaterThan(-1)
    expect(check).toBeLessThan(first)
    expect(script).toContain('mount /data')
    expect(script).not.toContain('mount -a')
  })

  it('runs the attribute script on the first boot, after the folders, then restarts ECS', () => {
    const run = lines.findIndex((l) => l.startsWith(SCRIPT_PATH))
    const chown = lines.findIndex((l) => l.includes('chown -R 10001:10001'))
    expect(run).toBeGreaterThan(chown)
    expect(lines[run + 1]).toBe('systemctl try-restart ecs --no-block || true')
    // The base config written at the start has no attribute line.
    const eof = lines.indexOf('ECSEOF')
    expect(lines.slice(0, eof).join('\n')).not.toContain('ECS_INSTANCE_ATTRIBUTES')
  })

  it('installs the attribute script as mode 755', () => {
    const cat = lines.findIndex((l) => l.startsWith(`cat > ${SCRIPT_PATH} <<'`))
    expect(cat).toBeGreaterThan(-1)
    expect(lines).toContain(`chmod 755 ${SCRIPT_PATH}`)
  })

  it('has the script remove the old line and write true or false', () => {
    const body = heredocBody(SCRIPT_PATH).join('\n')
    expect(body).toContain("sed -i '/^ECS_INSTANCE_ATTRIBUTES=/d'")
    expect(body).toContain(TRUE_LINE)
    expect(body).toContain(FALSE_LINE)
    expect(body).toContain('mountpoint -q')
    expect(body).toContain('>&2')
  })

  it('installs and enables a oneshot unit that runs before ECS starts', () => {
    const unit = heredocBody('/etc/systemd/system/portfolio-data-mounted-attribute.service')
    expect(unit).toEqual([
      '[Unit]',
      'Description=Advertise whether /data is mounted to the ECS agent',
      'After=local-fs.target data.mount',
      'Before=ecs.service',
      '',
      '[Service]',
      'Type=oneshot',
      `ExecStart=${SCRIPT_PATH}`,
      '',
      '[Install]',
      'WantedBy=multi-user.target',
    ])
    expect(lines).toContain('systemctl enable portfolio-data-mounted-attribute.service')
    const enable = lines.indexOf('systemctl enable portfolio-data-mounted-attribute.service')
    expect(lines.slice(0, enable).lastIndexOf('systemctl daemon-reload')).toBeGreaterThan(
      lines.findIndex((l) => l.includes('portfolio-data-mounted-attribute.service <<')),
    )
  })

  it('installs the attribute unit before the data volume steps, so a later boot always has it', () => {
    const enable = lines.indexOf('systemctl enable portfolio-data-mounted-attribute.service')
    expect(enable).toBeLessThan(lines.findIndex((l) => l.startsWith('VOL_ID=')))
  })

  it('installs the metadata block before anything that can fail', () => {
    const unit = lines.findIndex((l) => l.includes('block-imds-from-containers.service <<'))
    expect(unit).toBeGreaterThan(-1)
    expect(unit).toBeLessThan(lines.findIndex((l) => l.startsWith('VOL_ID=')))
    expect(script).toContain('systemctl enable --now --no-block block-imds-from-containers.service')
  })

  it('builds the device path in shell from the volume id', () => {
    expect(script).toContain('VOL_ID="vol-0123456789abcdef0"')
    expect(script).toContain('nvme-Amazon_Elastic_Block_Store_${VOL_ID//-/}')
  })

  it('does not try to parse a token-like volume id', () => {
    const token = '${Token[TOKEN.123]}'
    const out = bootScript({ ...opts, dataVolumeId: token }).join('\n')
    expect(out).toContain(`VOL_ID="${token}"`)
  })

  it('skips only the data steps when the device never appears', () => {
    expect(script).toContain('if [ -e "$DEV" ]; then')
    expect(script).toMatch(/else\n.*>&2/)
    expect(script).toContain('block-imds-from-containers.service')
    expect(script).toContain('amazon-cloudwatch-agent-ctl')
  })

  it('mounts /data by label with nofail', () => {
    expect(script).toContain('LABEL=pfolio-data /data xfs defaults,nofail 0 2')
    expect(script).toContain("grep -q 'LABEL=pfolio-data' /etc/fstab")
    expect(script).not.toContain('LABEL=portfolio-data')
  })

  it('uses an XFS label of at most 12 characters, the same one in mkfs and fstab', () => {
    const label = /mkfs\.xfs -L (\S+) /.exec(script)![1]
    expect(label).toBe(DATA_VOLUME_LABEL)
    expect(label.length).toBeLessThanOrEqual(12)
    expect(script).toContain(`LABEL=${label} /data xfs`)
  })

  it('starts the metadata block before the ECS agent', () => {
    const unit = lines.findIndex((l) => l === '[Unit]')
    const service = lines.findIndex((l, i) => i > unit && l === '[Service]')
    expect(lines.slice(unit, service)).toContain('Before=ecs.service')
  })

  it('never lets a missing ecs unit abort the script', () => {
    expect(lines.filter((l) => l.includes('systemctl try-restart ecs'))).toEqual([
      'systemctl try-restart ecs --no-block || true',
    ])
  })

  it('adds the fstab and swap lines only once', () => {
    const fstab = lines.filter((l) => l.includes('>> /etc/fstab'))
    expect(fstab).toHaveLength(2)
    for (const l of fstab) expect(l).toContain('grep -q')
    expect(script).toContain('dd if=/dev/zero of=/swapfile bs=1M count=2048')
    expect(script).toContain('swapon --show=NAME --noheadings | grep -qx /swapfile || swapon /swapfile')
  })

  it('gives the stateful apps their own folders', () => {
    expect(script).toContain('chown 999:999 /data/postgres')
    expect(script).toContain('chmod 700 /data/postgres')
    expect(script).toContain('mkdir -p /data/folio/storage /data/folio/chroma')
    expect(script).toContain('chown -R 10001:10001 /data/folio')
  })

  it('keeps containers away from the instance metadata, not from task credentials', () => {
    expect(script).toContain('-d 169.254.169.254/32 -j DROP')
    expect(script).toContain('After=docker.service')
    expect(script).toContain('Requires=docker.service')
    expect(script).toContain('WantedBy=multi-user.target')
        for (const l of lines) expect(l).not.toContain('169.254.170.2')
  })

  it('also blocks the metadata service for uid 999, the host-network PostgreSQL user, with an idempotent guard', () => {
    const rule = 'OUTPUT -d 169.254.169.254/32 -m owner --uid-owner 999 -j DROP'
    const line = lines.find((l) => l.startsWith('ExecStart=') && l.includes('--uid-owner 999'))
    expect(line).toBeDefined()
    expect(line).toContain(`iptables -C ${rule} || iptables -I OUTPUT 1 -d 169.254.169.254/32 -m owner --uid-owner 999 -j DROP`)
  })

  it('runs the CloudWatch agent as root so the uid 999 block never hits it', () => {
    expect((agentJsonFromScript() as any).agent.run_as_user).toBe('root')
  })

  it('reports memory and both disks, from the JSON the script writes', () => {
    const cfg = agentJsonFromScript() as any
    expect(cfg).toEqual(JSON.parse(JSON.stringify(cloudWatchAgentConfig)))
    expect(cfg.agent.metrics_collection_interval).toBe(60)
    expect(cfg.metrics.namespace).toBe('CWAgent')
    expect(cfg.metrics.append_dimensions).toEqual({ InstanceId: '${aws:InstanceId}' })
    expect(cfg.metrics.metrics_collected.mem.measurement).toContain('mem_used_percent')
    const disk = cfg.metrics.metrics_collected.disk
    expect(disk.measurement).toContain('used_percent')
    expect(disk.resources).toEqual(['/', '/data'])
    expect(disk.drop_device).toBe(true)
  })

  it('installs and starts the CloudWatch agent', () => {
    expect(script).toContain('dnf install -y amazon-cloudwatch-agent')
    expect(script).toContain(
      '/opt/aws/amazon-cloudwatch-agent/bin/amazon-cloudwatch-agent-ctl -a fetch-config -m ec2 -s -c file:/opt/aws/amazon-cloudwatch-agent/etc/amazon-cloudwatch-agent.json',
    )
  })

  describe('the attribute script, run for real', () => {
    function run(mounted: boolean, initial: string): { config: string } {
      const dir = mkdtempSync(join(tmpdir(), 'attr-'))
      const bin = join(dir, 'bin')
      mkdirSync(bin)
      // mountpoint does not exist on macOS and would need root paths on Linux: a stub decides instead.
      writeFileSync(join(bin, 'mountpoint'), `#!/bin/sh\nexit ${mounted ? 0 : 1}\n`)
      // BSD sed needs an explicit backup suffix after -i; GNU sed does not.
      writeFileSync(
        join(bin, 'sed'),
        '#!/bin/sh\nif /usr/bin/sed --version >/dev/null 2>&1; then exec /usr/bin/sed "$@"; fi\nshift\nexec /usr/bin/sed -i "" "$@"\n',
      )
      chmodSync(join(bin, 'mountpoint'), 0o755)
      chmodSync(join(bin, 'sed'), 0o755)
      const scriptFile = join(dir, 'attr.sh')
      writeFileSync(scriptFile, heredocBody(SCRIPT_PATH).join('\n') + '\n')
      const config = join(dir, 'ecs.config')
      writeFileSync(config, initial)
      execFileSync('bash', [scriptFile], {
        env: {
          PATH: `${bin}:/usr/bin:/bin`,
          PORTFOLIO_ECS_CONFIG: config,
          PORTFOLIO_DATA_DIR: join(dir, 'data'),
          PORTFOLIO_MOUNT_WAIT_SECONDS: '0',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      return { config: readFileSync(config, 'utf8') }
    }

    const base = 'ECS_CLUSTER=portfolio\nECS_ENABLE_TASK_IAM_ROLE=true\n'

    it('replaces an old true line with exactly one false line when /data is not mounted', () => {
      const { config } = run(false, `${base}${TRUE_LINE}\n`)
      const attrs = config.split('\n').filter((l) => l.startsWith('ECS_INSTANCE_ATTRIBUTES='))
      expect(attrs).toEqual([FALSE_LINE])
      expect(config).not.toContain('"true"')
      expect(config).toContain('ECS_CLUSTER=portfolio')
    })

    it('replaces an old false line with exactly one true line when /data is mounted', () => {
      const { config } = run(true, `${base}${FALSE_LINE}\n`)
      expect(config.split('\n').filter((l) => l.startsWith('ECS_INSTANCE_ATTRIBUTES='))).toEqual([TRUE_LINE])
    })

    it('adds the line when there was none', () => {
      const once = run(true, base).config
      expect(once.split('\n').filter((l) => l.startsWith('ECS_INSTANCE_ATTRIBUTES='))).toEqual([TRUE_LINE])
    })
  })

  it('is valid bash', () => {
    expect(() => execFileSync('bash', ['-n'], { input: script })).not.toThrow()
  })

  it('never uses an em dash', () => {
    expect(script).not.toContain('\u2014')
  })
})
