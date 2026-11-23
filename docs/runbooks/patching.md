# Patching runbook

Monthly, overnight US Eastern. Every change to AWS needs James's OK, one action at a time.

```sh
aws sso login --profile portfolio
export AWS_PROFILE=portfolio
export ALERT_EMAIL=<alert-email>   # every cdk command needs it, even for PortfolioApps
ID=$(aws ec2 describe-instances --filters Name=tag:aws:cloudformation:stack-name,Values=PortfolioApps \
  Name=instance-state-name,Values=pending,running,stopping,stopped \
  --query 'Reservations[].Instances[].InstanceId' --output text)
VOL=$(aws ssm get-parameter --name /portfolio/infra/data-volume-id --query Parameter.Value --output text)
```

## Monthly patch

1. Confirm a recent snapshot exists (DLM takes one daily at 08:00 UTC):
   ```sh
   aws ec2 describe-snapshots --owner-ids self --filters Name=volume-id,Values="$VOL" \
     --query 'sort_by(Snapshots,&StartTime)[-1].[SnapshotId,StartTime,State]' --output text
   ```
2. Upgrade, either in a Session Manager shell (`aws ssm start-session --target "$ID"`):
   ```sh
   sudo dnf upgrade --releasever=latest -y
   ```
   or through Run Command:
   ```sh
   CMD=$(aws ssm send-command --instance-ids "$ID" --document-name AWS-RunShellScript \
     --parameters 'commands=["sudo dnf upgrade --releasever=latest -y"]' --query Command.CommandId --output text)
   aws ssm wait command-executed --command-id "$CMD" --instance-id "$ID"   # gives up after about 100 s: run it again
   aws ssm get-command-invocation --command-id "$CMD" --instance-id "$ID" --query Status   # "Success"
   ```
3. Reboot: `aws ec2 reboot-instances --instance-ids "$ID"`. The server was back in about 1 minute
   in the 2026-11-22 drill. Live apps fail over to the fallback page while they have no healthy task.
4. Run "After every reboot" below.
5. **The same night, rebuild and redeploy each live app's image** (Packwright, Open Door, Resume IQ,
   Folio): in each repo, run its CI workflow by hand on `main` (Actions, the workflow, "Run
   workflow", branch `main`; or `gh workflow run <workflow file> --repo <owner/repo> --ref main`),
   and James approves its `production` deployment. The deploy job (Phase 3) builds
   `portfolio/<slug>`, runs the setup task if there is one, updates the service, and smoke-tests it.
   (Re-running an old run does not work: GitHub allows re-runs only within 30 days.)
   After the releases, run the revision check (Phase 3 plan, Task 1, Interfaces) once for every app and
   one `PortfolioApps` deploy after the last release, so a schedule never points at an image that has
   aged out of ECR (each repository keeps 5 images). If the schedules are paused, check their state after that deploy ("Pause and resume").

Expect one `portfolio-postgres-stopped` email (one per PostgreSQL restart), a
`<slug>-no-healthy-host` email for each live app, and a `portfolio-scheduled-job-failed` only if a
cleanup job ran while PostgreSQL was restarting.

## After every reboot

Also used after a recovery, a restore, and an instance replacement. From your laptop:

```sh
aws ecs list-attributes --cluster portfolio --target-type container-instance \
  --attribute-name data-mounted --query 'attributes[].[targetId,value]' --output text   # true
aws ecs describe-services --cluster portfolio --services postgres \
  --query 'services[0].[runningCount,desiredCount]' --output text                     # 1 1
aws ec2 describe-instances --instance-ids "$ID" \
  --query 'Reservations[0].Instances[0].MetadataOptions.[HttpTokens,HttpPutResponseHopLimit]' --output text   # required 1
```

In a server shell (`aws ssm start-session --target "$ID"`):

```sh
# /data: xfs, label pfolio-data, exactly one device with that label
findmnt /data
lsblk -o NAME,SERIAL,LABEL,SIZE,MOUNTPOINT   # SERIAL is the volume ID without its dash
ls -ln /data          # postgres 999, folio 10001 (ls -l names 999 systemd-oom on the host; expected)

# the attribute: one line, {"data-mounted":"true"}, and the per-boot unit succeeded
grep ECS_INSTANCE_ATTRIBUTES /etc/ecs/ecs.config
systemctl show -p Result portfolio-data-mounted-attribute.service      # Result=success

# PostgreSQL healthy (its health check allows 180 s to start)
PG=$(sudo docker ps --filter label=com.amazonaws.ecs.task-definition-family=postgres --format '{{.Names}}')
sudo docker ps --filter name="$PG" --format '{{.Status}}'               # Up ... (healthy)
sudo docker exec "$PG" pg_isready -h 172.17.0.1 -U postgres             # accepting connections

# the metadata block: both rules present, and a bridge container cannot reach the address
sudo iptables -C DOCKER-USER -i docker+ -d 169.254.169.254/32 -j DROP && echo bridge-block-ok
sudo iptables -C OUTPUT -d 169.254.169.254/32 -m owner --uid-owner 999 -j DROP && echo uid999-block-ok
sudo docker run --rm public.ecr.aws/docker/library/busybox wget -T 3 -O /dev/null http://169.254.169.254/ 2>&1 | tail -n 1
# blocked: "wget: download timed out". Any line naming an HTTP status (IMDSv2 answers 401) means
# containers reach the metadata service: stop and tell James.
```

### If data-mounted is false

PostgreSQL runs only where `data-mounted` is `true` (its service's placement constraint), and so
do Folio's tasks once Phase 3 Task 8 gives them the same constraint. The
`portfolio-data-mounted-attribute` unit sets it on every boot, before ECS starts, from whether
`/data` is mounted (it is in `/etc/fstab` with `nofail`, so the boot carries on without it). The
attribute is not re-checked until the next boot, so a hand `umount` leaves it `true`.

1. Look: `sudo journalctl -b -u portfolio-data-mounted-attribute.service`,
   `lsblk -o NAME,SERIAL,FSTYPE,LABEL,SIZE,MOUNTPOINT`, and on a first boot
   `sudo grep ERROR /var/log/cloud-init-output.log`.
2. **The device has no filesystem (no `FSTYPE`, no label): stop and confirm with James.** Never run
   `mkfs` by hand unless the device's `SERIAL` matches `$VOL` and James confirms `$VOL` is a new,
   empty volume. A restored or long-lived volume always has the label `pfolio-data`.
3. If the volume is attached and labeled but the fstab line is missing (a first boot that never saw
   the device), add the line the boot script writes, mount, and make the data folders (the boot
   script skipped them):
   ```sh
   grep -q 'LABEL=pfolio-data' /etc/fstab || echo 'LABEL=pfolio-data /data xfs defaults,nofail 0 2' | sudo tee -a /etc/fstab
   sudo mkdir -p /data && sudo mount /data && findmnt /data
   sudo mkdir -p /data/postgres /data/folio/storage /data/folio/chroma
   sudo chown 999:999 /data/postgres && sudo chmod 700 /data/postgres && sudo chown -R 10001:10001 /data/folio
   ```
4. Reboot (`aws ec2 reboot-instances --instance-ids "$ID"`), so the unit sets `true` before ECS
   starts, and run the checks again.

## Pause and resume the scheduled jobs

Before any hand `umount /data` (an instance replacement, a restore, a teardown), and to contain a
compromised deploy. Folio's cleanup mounts `/data/folio/storage`, and the other cleanups need
PostgreSQL. CloudFormation does not see this change, so resume by hand afterwards.

```sh
D=$(mktemp -d)
aws scheduler list-schedules --group-name portfolio-jobs --state ENABLED \
  --query 'Schedules[].Name' --output text | tr '\t' '\n' > "$D/enabled"   # only these get resumed
set_state() {   # set_state DISABLED|ENABLED
  while read -r n; do
    [ -n "$n" ] || continue
    aws scheduler get-schedule --group-name portfolio-jobs --name "$n" </dev/null \
      | jq --arg s "$1" 'del(.Arn, .CreationDate, .LastModificationDate) | .State = $s' > "$D/$n.json"
    aws scheduler update-schedule --cli-input-json "file://$D/$n.json" </dev/null
  done < "$D/enabled"
}
set_state DISABLED
```

Keep that shell (or `$D`) open; afterwards resume with `set_state ENABLED`. Phase 3 Task 1
creates the schedules, so this has never run (not yet observed; check
`aws scheduler list-schedules --group-name portfolio-jobs --query 'Schedules[].[Name,State]'`
after each use). After any `PortfolioApps` deploy while paused, check the schedules' state (`aws scheduler list-schedules --group-name portfolio-jobs`) and re-run the disable step (`set_state DISABLED`) if any came back ENABLED: a moved revision makes CloudFormation update that schedule and write `State: ENABLED`. A job already running finishes; check `aws ecs list-tasks --cluster portfolio`
shows no `-cleanup` task before you unmount.

## Planned instance replacement (a new AMI)

`CONFIG.amiId` in `lib/config.ts` changes only this way, never as a side effect of another change.
A new AMI replaces the instance, and CloudFormation would create the new volume attachment while the
old one still holds the volume (`VolumeInUse`). So the volume comes off first. A quiet night, on a branch.

1. The new AMI:
   ```sh
   aws ssm get-parameter --name /aws/service/ecs/optimized-ami/amazon-linux-2023/recommended --query Parameter.Value --output text
   ```
   Note `image_id` and `image_name`.
2. A snapshot by hand, and the current Elastic IP:
   ```sh
   S=$(aws ec2 create-snapshot --volume-id "$VOL" --description "before instance replacement" --query SnapshotId --output text)
   aws ec2 wait snapshot-completed --snapshot-ids "$S"
   aws ec2 describe-addresses --filters Name=instance-id,Values="$ID" --query 'Addresses[0].PublicIp' --output text
   ```
3. Pause the scheduled jobs (above), then stop the data users and unmount:
   ```sh
   aws ecs update-service --cluster portfolio --service postgres --desired-count 0
   aws ecs wait services-stable --cluster portfolio --services postgres
   aws ecs update-service --cluster portfolio --service folio --desired-count 0   # once Folio is live
   aws ecs wait services-stable --cluster portfolio --services folio              # once Folio is live
   ```
   In a server shell: `sudo umount /data`, then `findmnt /data` prints nothing.
   From here until step 7, `portfolio-server-data-disk-high` alarms (an unmounted `/data` counts).
4. **Deploy 1, detach the volume.** Remove the `new ec2.CfnVolumeAttachment(this, 'DataVolumeAttachment', ...)`
   block from `lib/constructs/server.ts` (temporarily; `test/server.test.ts` fails meanwhile, and
   this state is never committed). `npx cdk diff PortfolioApps` shows the attachment removed and
   `PostgresService` losing its `DependsOn` on it (harmless: it depends on the whole `Server`
   construct). Stop if anything else changes. Run the revision check (Phase 3 plan, Task 1), deploy, check
   the schedules are still DISABLED ("Pause and resume" above), then check
   `aws ec2 describe-volumes --volume-ids "$VOL" --query 'Volumes[0].State'` gives `available`.
   Do not detach by hand instead: CloudFormation would then delete an attachment that no longer
   exists (not yet observed whether that fails the deploy; check the stack events if it happens).
5. **Deploy 2, replace the instance and re-attach.** Put the block back, and set `amiId` and its
   comment (date, image name) in `lib/config.ts`. The diff should show the instance and the Elastic
   IP association replaced, the attachment added, and the server alarms updated. Stop if `ElasticIp`
   or the `postgres` service shows a replace. Deploy. Whether CloudFormation can create the new
   association while the old one still exists is not yet observed (check step 8; if the deploy
   fails on `ElasticIpAssociation`, stop and work it out with James). **If Deploy 2 fails, scale
   nothing up:** the volume stays detached and safe. Run the revision check (Phase 3 plan, Task 1) before Deploy 2, and check the
   schedules are still DISABLED after it.
6. After about 3 minutes (first boot), refresh `ID` (the old instance is gone; rerun the preamble's
   `ID=` line) and confirm the boot **found the existing filesystem and did not format it**:
   ```sh
   sudo grep -E 'meta-data=|ERROR' /var/log/cloud-init-output.log   # prints nothing (mkfs prints meta-data=)
   sudo cat /data/postgres/PG_VERSION                               # 17
   ```
7. Run "After every reboot" (`data-mounted` must be `true`), then bring the data users back and
   resume the scheduled jobs (`set_state ENABLED`):
   ```sh
   aws ecs update-service --cluster portfolio --service postgres --desired-count 1
   aws ecs update-service --cluster portfolio --service folio --desired-count 1   # once Folio is live
   ```
8. Check the Elastic IP is the same as in step 2, and `aws ecs list-container-instances --cluster portfolio`
   lists one instance.
9. Commit the `lib/config.ts` change (with James's OK). Delete the hand snapshot after a week, with
   James's OK: `aws ec2 delete-snapshot --snapshot-id "$S"`.

### Expected emails after a new instance

- `portfolio-server-cpu-credits-low` for about 4 hours (standard credits, no launch credits), then an OK.
- `portfolio-server-data-disk-high` while `/data` is unmounted (steps 3 to 7), then an OK.
- One `portfolio-postgres-stopped` per PostgreSQL restart (step 3 sends one).
- `<slug>-no-healthy-host` for each live app while it moves to the new instance.
