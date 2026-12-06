# Restore runbook

Rebuilding the stacks, restoring the data volume, rotating secrets, and what must never be deleted.
Every change to AWS needs James's OK, one action at a time. **Never delete or format a volume
without an explicit OK from James for that one action.**

## Before you start

```sh
aws sso login --profile portfolio
export AWS_PROFILE=portfolio
export ALERT_EMAIL=<alert-email>   # every cdk command needs it, even for PortfolioApps
ID=$(aws ec2 describe-instances --filters Name=tag:aws:cloudformation:stack-name,Values=PortfolioApps \
  Name=instance-state-name,Values=pending,running,stopping,stopped \
  --query 'Reservations[].Instances[].InstanceId' --output text)
VOL=$(aws ssm get-parameter --name /portfolio/infra/data-volume-id --query Parameter.Value --output text)
```

Rerun the `ID=` line whenever the instance may have changed (after a rebuild or a replacement).
Run `npx cdk diff <Stack>` before every deploy and stop if anything stateful shows a replace.

**Stack order.** The stacks share SSM parameters, not exports:

| Stack | Writes | Reads |
|---|---|---|
| `PortfolioBaseline` | `/portfolio/infra/alerts-topic-arn` | nothing |
| `PortfolioLongLived` | `certificate-arn`, `data-volume-id`, `fallback-domain` | the alerts topic; the ALB parameters once any app is live |
| `PortfolioApps` | `alb-dns-name`, `alb-canonical-zone-id`, `vpc-cidr`, `cluster-name` | the alerts topic, the certificate, the data volume |

- A fresh build goes Baseline, LongLived, Apps.
- Once an app is live (`live: true` in `lib/apps.ts`), LongLived reads the ALB parameters, so after
  a rebuild deploy **Apps before LongLived**. LongLived then points the failover records at the new
  load balancer. With Apps deleted, LongLived cannot deploy at all until Apps writes them again.
- Teardown goes in reverse: Apps, then LongLived, then Baseline.

## Tear down PortfolioApps

The data volume belongs to LongLived and survives this. Do it in this order, or the volume is
detached while in use:

1. Pause the scheduled jobs (`patching.md`, "Pause and resume the scheduled jobs").
2. Scale every service to 0, PostgreSQL included, and wait:
   ```sh
   for s in opendoor packwright resumeiq folio postgres; do
     aws ecs update-service --cluster portfolio --service "$s" --desired-count 0 &&
       aws ecs wait services-stable --cluster portfolio --services "$s"
   done
   ```
   (An app that has never been deployed has no service yet; skip its error.)
3. In a server shell (`aws ssm start-session --target "$ID"`): `sudo umount /data`, then
   `findmnt /data` prints nothing.
4. The app services are created by each app's deploy workflow, not by CDK, so delete them and wait:
   ```sh
   aws ecs delete-service --cluster portfolio --service <slug> --force
   aws ecs wait services-inactive --cluster portfolio --services <slug>
   ```
5. `npx cdk destroy PortfolioApps`. (Not yet observed: whether the cluster delete succeeds right
   after workflow-made services go inactive; if it fails, check `aws ecs list-services --cluster portfolio`
   and retry the destroy. A second failure case: `ClusterContainsContainerInstancesException` while
   the terminated instance's container instance is still registered; check
   `aws ecs list-container-instances --cluster portfolio`, and if it lingers, run
   `aws ecs deregister-container-instance --cluster portfolio --container-instance <arn> --force`
   and retry.)
6. Check the volume is free: `aws ec2 describe-volumes --volume-ids "$VOL" --query 'Volumes[0].State'`
   gives `available`.

The ALB's access-log bucket is kept and empties itself in 14 days; delete it by hand after that.
While Apps is gone, each live app's `<slug>-no-healthy-host` and `<slug>-target-5xx` alarms are gone
too, and its Route 53
health check points at a missing alarm. Whether Route 53 then serves the fallback is not yet
observed; check `aws route53 get-health-check-status --health-check-id <id>` and `dig <slug>.jameslittlefield.net`.

## Rebuild PortfolioApps

1. Run the revision check (`docs/plans/2026-11-22-phase-3-deploy-and-go-live.md`, Task 1, Interfaces), then
   `npx cdk deploy PortfolioApps --no-rollback`. Use `--no-rollback` on a first create, so a failure
   keeps what was built and a second run of the same command retries it. The server boots in about
   3 minutes, and PostgreSQL waits for it (its service has no deployment circuit breaker).
2. Rerun the preamble's `ID=` line (the instance is new).
3. **If any app is live: `npx cdk deploy PortfolioLongLived` now.** Apps has written the ALB
   parameters, and the new per-app alarms are not `OK` (no tasks yet), so Route 53 keeps serving
   the fallback while the records move to the new load balancer. Whether the old health checks
   follow the re-created alarms of the same name is not yet observed; check
   `aws route53 get-health-check-status` for each, and `dig`, once each app is healthy (step 7).
4. **If the deploy hung on the `postgres` service,** it cannot be placed, and CloudFormation waits
   until its own time limit. Check:
   ```sh
   aws ecs describe-services --cluster portfolio --services postgres --query 'services[0].events[:5].message'
   aws ecs list-attributes --cluster portfolio --target-type container-instance \
     --attribute-name data-mounted --query 'attributes[].[targetId,value]' --output text
   ```
   PostgreSQL runs only where `data-mounted` is `true`. If it is `false`, see `patching.md`,
   "If data-mounted is false".
5. **New Elastic IP.** The rebuild gets a new one. Put it in MongoDB Atlas network access (and
   remove the old one):
   `aws ec2 describe-addresses --filters Name=instance-id,Values="$ID" --query 'Addresses[0].PublicIp' --output text`.
6. **New load balancer and target groups.** Update each app repo's variables `ALB_DNS_NAME`
   (`aws ssm get-parameter --name /portfolio/infra/alb-dns-name --query Parameter.Value --output text`)
   and `TARGET_GROUP_ARN` (`aws elbv2 describe-target-groups --names <slug> --query 'TargetGroups[0].TargetGroupArn' --output text`).
7. **Recreate the app services:** in each repo, run its CI workflow by hand on `main` (Actions,
   "Run workflow"; Phase 3), and James approves the `production` deployment. It creates the service
   and runs the setup task, if the app has one. There is nothing to resume: the rebuild made the
   schedules again, enabled for live apps (check
   `aws scheduler list-schedules --group-name portfolio-jobs --query 'Schedules[].[Name,State]'`).
   Expect "job failed to start" emails (`portfolio-scheduled-job-failed-to-start`) until each app's
   workflow has pushed an image again: the pinned revisions point at images in a newly emptied
   repository. To make sure the schedules point at the revisions just deployed, finish this step with
   the revision check (Phase 3 plan, Task 1, Interfaces) and one more `PortfolioApps` deploy.
   If an app's GitHub repo was deleted and recreated, it has a new repo ID: update that app's
   `repoId` in `lib/apps.ts` and deploy `PortfolioApps` first, or its deploy role will refuse the workflow.
8. Run the checks in `patching.md`, "After every reboot". Expect a `portfolio-server-cpu-credits-low`
   email for about 4 hours (a new instance has standard credits), then OK, and one
   `portfolio-postgres-stopped` per PostgreSQL restart.

## Restore the data volume from a snapshot

DLM snapshots every volume tagged `portfolio:data=true` daily at 08:00 UTC and keeps 7. The policy
belongs to LongLived: a volume kept outside that stack (after LongLived is deleted) gets no
snapshots. **Keep the old volume until step 6 passes;** it holds up to 24 hours of newer data,
and after a compromise it is the evidence. Only one `pfolio-data` volume is ever attached at once.

1. **Choose the snapshot by its source volume ID** (never by tag alone: a blank volume carries the
   same tag, and its snapshot would be formatted on boot):
   ```sh
   aws ec2 describe-snapshots --owner-ids self --filters Name=volume-id,Values="$VOL" Name=status,Values=completed \
     --query 'sort_by(Snapshots,&StartTime)[].[SnapshotId,StartTime,VolumeSize]' --output text
   ```
   Take the newest, or after a compromise one from before it. Snapshots from before an earlier
   restore sit under the older volume's ID: list them with `Name=tag:portfolio:data,Values=true`
   and check each one's `VolumeId` against the volumes you know held data.
2. Create the volume in `CONFIG.primaryAz` (`us-east-1a`, the server's zone), tagged so DLM
   snapshots it:
   ```sh
   NEW=$(aws ec2 create-volume --snapshot-id <snap-id> --availability-zone us-east-1a --volume-type gp3 --encrypted \
     --tag-specifications 'ResourceType=volume,Tags=[{Key=Name,Value=portfolio-data},{Key=portfolio:data,Value=true}]' \
     --query VolumeId --output text)
   aws ec2 wait volume-available --volume-ids "$NEW"
   ```
3. **Take the old volume out first.** Both volumes carry the filesystem label `pfolio-data`, and
   `/etc/fstab` mounts `/data` by that label, so two attached at once is ambiguous. If the server is
   running:
   - Pause the scheduled jobs (`patching.md`). Scale `postgres` (and `folio`) to 0 and
     `aws ecs wait services-stable` for each.
   - In a server shell: `sudo umount /data`, then `findmnt /data` prints nothing.
   - `aws ec2 detach-volume --volume-id "$VOL"` and `aws ec2 wait volume-available --volume-ids "$VOL"`.
   - **Keep it,** out of DLM and clearly named:
     `aws ec2 delete-tags --resources "$VOL" --tags Key=portfolio:data` and
     `aws ec2 create-tags --resources "$VOL" --tags Key=Name,Value=portfolio-data-old-<date>`.
   - Hand-detaching leaves CloudFormation an attachment to delete in step 5. Expect that cleanup to
     fail without failing the update (not yet observed; check the stack events).
4. Point the stack at the new volume (keep `OLD_VOL=$VOL` for step 7):
   `OLD_VOL=$VOL; aws ssm put-parameter --name /portfolio/infra/data-volume-id --type String --value "$NEW" --overwrite; VOL=$NEW`.
5. Run the revision check (Phase 3 plan, Task 1), then deploy `PortfolioApps` (with `--no-rollback` if this is a fresh create).
   - **Fresh create:** the first boot finds the filesystem, does not format it, and mounts it.
   - **Running server:** the template does not change (only the resolved parameter does), so
     `cdk diff` may show nothing. Review the change set instead:
     ```sh
     npx cdk deploy PortfolioApps --method=prepare-change-set --change-set-name restore-volume
     aws cloudformation describe-change-set --stack-name PortfolioApps --change-set-name restore-volume \
       --query 'Changes[].ResourceChange.[LogicalResourceId,Action,Replacement]' --output table
     ```
     It should show `ServerDataVolumeAttachment...` replaced and `ServerInstance...` modified in
     place (new user data is a stop and start), and nothing else. Stop if the instance shows a
     replace, or if `PostgresService...` is updated (that would set its count back to 1). Then
     `aws cloudformation execute-change-set --stack-name PortfolioApps --change-set-name restore-volume`
     and `aws cloudformation wait stack-update-complete --stack-name PortfolioApps`. The server
     restarts before the new attachment exists, so `data-mounted` may come up `false`: reboot once
     (`aws ec2 reboot-instances --instance-ids "$ID"`).
   - **If the schedules were paused (step 3), check them after this deploy:**
     `aws scheduler list-schedules --group-name portfolio-jobs --query 'Schedules[].[Name,State]'`.
     Re-run `set_state DISABLED` (`patching.md`, "Pause and resume") if any came back `ENABLED`.
6. Verify: the checks in `patching.md`, "After every reboot", and `sudo cat /data/postgres/PG_VERSION`
   (17). Scale `postgres` (and `folio`) back to 1, resume the scheduled jobs, and check each app's
   data in a browser.
7. **Delete the old volume: stop and confirm with James first, as its own action.** Only after
   step 6 passed, and never while it is evidence. If it is LongLived's own `DataVolume`
   (`aws cloudformation describe-stack-resources --stack-name PortfolioLongLived --query "StackResources[?ResourceType=='AWS::EC2::Volume'].PhysicalResourceId"`),
   deleting it leaves that stack drifted; keeping it costs about $1.60 a month (20 GiB gp3).
   Then `aws ec2 delete-volume --volume-id "$OLD_VOL"`.
8. The parameter belongs to LongLived. A LongLived deploy that replaced its own volume or that
   parameter would write the stack's volume ID back, so check the parameter after LongLived deploys.

## Re-run each app's setup task (Phase 3)

After a rebuild or a restore, once PostgreSQL is healthy. Open Door (`opendoor-setup`) and Resume IQ
(`resumeiq-setup`) have one; Packwright and Folio do not. Running the app's CI workflow by hand on
`main` runs it, or by hand:

```sh
T=$(aws ecs run-task --cluster portfolio --launch-type EC2 --task-definition <slug>-setup --query 'tasks[0].taskArn' --output text)
aws ecs wait tasks-stopped --cluster portfolio --tasks "$T"
aws ecs describe-tasks --cluster portfolio --tasks "$T" --query 'tasks[0].containers[].exitCode'   # [0]
```

A volume that was empty (no snapshot) also needs each app's database steps from Phase 3 again
(roles and databases, created with the superuser password).

## Re-create PortfolioLongLived

Deleting LongLived keeps the certificate, the data volume, and the fallback site's distribution and
bucket (all `RETAIN`). Before re-creating it:

1. **Remove the fallback leftovers by hand,** or their aliases and names collide: the CloudFront
   distribution (it still holds the four app hostnames), its origin access control, and its function.
   Disable the distribution, wait for `aws cloudfront wait distribution-deployed --id <id>`, then
   `aws cloudfront delete-distribution`, `delete-origin-access-control`, and `delete-function`
   (each needs `--if-match <etag>`). The old bucket can be emptied and deleted.
2. The new stack makes a **new, empty data volume** and writes its ID to the parameter. To keep the
   old data, before deploying Apps:
   - Put the retained volume's ID in `/portfolio/infra/data-volume-id` (step 4 above).
   - Take the DLM tag off the stack's empty volume, so no blank snapshot is ever a candidate:
     `aws ec2 delete-tags --resources <empty-vol-id> --tags Key=portfolio:data`. Leave the volume itself alone.
   - The retained volume keeps its `portfolio:data` tag, so the new snapshot policy covers it.
3. The new stack makes a new wildcard certificate. The old one (kept) can be deleted in ACM.

## Secrets and forensics

Linked from `incident.md`. Work on your laptop unless a step says "server shell". Put a value on
the clipboard only for the step that pastes it, then clear it with `pbcopy </dev/null`.

### Rotate a PostgreSQL login

Passwords are `openssl rand -hex 32` (no `/` or `+`, which break URL parsers). Set the URL in
SSM and copy the password, without printing either:

```sh
P=$(openssl rand -hex 32)
aws ssm put-parameter --name /portfolio/<slug>/<URL_NAME> --type SecureString --overwrite \
  --value "<scheme>://<login>:${P}@172.17.0.1:5432/<database>"
printf %s "$P" | pbcopy; unset P
```

The URL formats are in `docs/secrets.md` and each app's notes.
- **Open Door `od_app_login` (`DATABASE_URL`) and `od_cleanup_login` (`CLEANUP_DATABASE_URL`):**
  per `open-door/docs/DEPLOY.md`, change the URL in SSM, then run the setup (its bootstrap resets
  each login's password from its URL) by running the CI workflow by hand on `main`, which also
  restarts the service. No `\password` and no clipboard needed.
- **Open Door `opendoor_owner` (`MIGRATION_DATABASE_URL`) and Resume IQ `resumeiq` (`DATABASE_URL`):**
  change the URL, then in psql as the superuser (below) run `\password <login>` and paste twice.
  Then restart (Open Door: the CI workflow by hand, so the setup runs; Resume IQ:
  `aws ecs update-service --cluster portfolio --service resumeiq --force-new-deployment`).

### Rotate the PostgreSQL superuser

Changing SSM alone changes nothing: the password only seeds a brand-new data folder.

1. Laptop: store the new value and copy it:
   ```sh
   V=$(openssl rand -hex 32)
   aws ssm put-parameter --name /portfolio/postgres/superuser-password --type SecureString --value "$V" --overwrite
   printf %s "$V" | pbcopy; unset V
   ```
2. Server shell: log in with the old password, still in the container's `POSTGRES_PASSWORD`
   (psql does not read that name, so pass it as `PGPASSWORD`):
   ```sh
   PG=$(sudo docker ps --filter label=com.amazonaws.ecs.task-definition-family=postgres --format '{{.Names}}')
   sudo docker exec -it "$PG" sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -h 172.17.0.1 -U postgres'
   ```
   At the prompt: `\password postgres`, paste twice, `\q`. Clear the clipboard. If this step
   fails, do not restart PostgreSQL: retry it (the container still holds the old password).
   If PostgreSQL did restart between step 1 and this step, the container's `POSTGRES_PASSWORD` now
   holds the new value while the database still has the old password. Fall back to the container's local Unix socket, which lets the
   superuser log in without a password. The restart gave the container a new name, so rerun the `PG=` line
   from step 2 first, then `sudo docker exec -it "$PG" psql -U postgres` (no `-h`),
   then `\password postgres` as above.
3. Restart PostgreSQL, so `POSTGRES_PASSWORD` matches again (every database app errors for about a
   minute, and one `portfolio-postgres-stopped` email):
   `aws ecs update-service --cluster portfolio --service postgres --force-new-deployment` and
   `aws ecs wait services-stable --cluster portfolio --services postgres`.

### Rotate Open Door's keyring

`ENCRYPTION_KEYRING` is lines of `id:base64`, newest first; the newest wraps, any line unwraps.
Add a new line on top and keep the old one:

```sh
OLD_KEYRING=$(aws ssm get-parameter --with-decryption --name /portfolio/opendoor/ENCRYPTION_KEYRING --query Parameter.Value --output text)
printf '%s\n' "$OLD_KEYRING" | cut -d: -f1          # the IDs only; the new one must be unused
N=<next ID>
aws ssm put-parameter --name /portfolio/opendoor/ENCRYPTION_KEYRING --type SecureString --overwrite \
  --value "$(printf '%s:%s\n%s' "$N" "$(openssl rand -base64 32)" "$OLD_KEYRING")"
unset OLD_KEYRING N
aws ecs update-service --cluster portfolio --service opendoor --force-new-deployment
```

Remove the old line once its sandboxes have expired (24 hours), then force a new deployment again:

```sh
V=$(aws ssm get-parameter --with-decryption --name /portfolio/opendoor/ENCRYPTION_KEYRING --query Parameter.Value --output text | head -n 1)
aws ssm put-parameter --name /portfolio/opendoor/ENCRYPTION_KEYRING --type SecureString --overwrite --value "$V"; unset V
```

After a leak you may remove it at once: sandboxes it wrapped then show as unreadable, and visitors start new ones (`open-door/docs/DATA-INVENTORY.md`).

### A leaked AWS access key

After making it inactive (`incident.md`):

```sh
K=<AKIA...>
for r in $(aws ec2 describe-regions --query 'Regions[].RegionName' --output text); do
  echo "== $r"; aws cloudtrail lookup-events --region "$r" --lookup-attributes AttributeKey=AccessKeyId,AttributeValue="$K" \
    --query 'Events[].[EventTime,EventName]' --output text
done
```

`lookup-events` reads each region's CloudTrail event history (90 days); older events are in the
multi-region trail's bucket. Look for persistence too: IAM events (global, in `us-east-1`) such as
`CreateUser`, `CreateAccessKey`, `CreateLoginProfile`, `AttachUserPolicy`, `PutUserPolicy`, and
`CreateRole` (`--lookup-attributes AttributeKey=EventName,AttributeValue=<name>`), and
`RunInstances` in every region (the loop above, with `EventName`). Delete the key once nothing
needs it: `aws iam delete-access-key --user-name <user> --access-key-id "$K"`.

### After a compromised deploy

After the containment in `incident.md`:

1. **New task definitions in every family** (registration is not limited to the app's own):
   ```sh
   aws cloudtrail lookup-events --lookup-attributes AttributeKey=EventName,AttributeValue=RegisterTaskDefinition \
     --query 'Events[].[EventTime,Username]' --output text
   for f in $(aws ecs list-task-definition-families --status ACTIVE --query families --output text); do
     aws ecs list-task-definitions --family-prefix "$f" --sort DESC --query 'taskDefinitionArns[:3]' --output text
   done
   aws ecs describe-task-definition --task-definition <family:revision> \
     --query 'taskDefinition.[volumes,containerDefinitions[].[image,user,mountPoints]]'
   ```
   Look in every `-web`, `-setup`, and `-cleanup` family and `postgres` for host paths other than
   the app's own, unknown images, and root users.
2. **Service wiring:** for each service,
   `aws ecs describe-services --cluster portfolio --services <name> --query 'services[0].[taskDefinition,loadBalancers]'`.
   Look for a target group other than `<slug>`.
3. **If the host may have been reached** (the default assumption), credentials taken from it may
   still work: the instance role's and every `<slug>-execution` role's (which read that app's SSM).
   Replace the server (`patching.md`, "Planned instance replacement"; it needs a changed `amiId`,
   so if no newer AMI exists, plan the replacement with James) and consider restoring `/data`
   from a snapshot older than the compromise (above). Then, in the IAM console, "Revoke active
   sessions" on the instance role (the role in the instance's profile) and on every
   `<slug>-execution` role. That denies every session issued before the revoke, the new server's
   included, so stop and start the server and force a new deployment of every service, so all
   take fresh credentials (not yet observed; check
   `aws ecs describe-container-instances --cluster portfolio --container-instances <arn> --query 'containerInstances[0].agentConnected'`
   is `true`).
4. **Rotate every app's secrets** (names only:
   `aws ssm describe-parameters --parameter-filters Key=Path,Option=Recursive,Values=/portfolio/ --query 'Parameters[].Name'`),
   the PostgreSQL superuser and login passwords, and Open Door's keyring (sections above), and the
   keys at their sources. Then force a new deployment of every service and resume the scheduled jobs.

## Never delete

- **The DNS record `_14de4f2aa278ab51596e712dc49ecbea.jameslittlefield.net`.** It validates both
  the wildcard certificate and the portfolio site's own console-made certificate. Leave it when
  deleting any stack or certificate.
- **AWS's `Default-Services-Monitor`.** Baseline's anomaly subscription (`portfolio-anomalies-5-usd`)
  attaches to it by ARN (`CONFIG.anomalyMonitorArn`), and an account may have only one AWS services
  monitor. If it is gone, the subscription has nothing to attach to: create a new services
  monitor, put its ARN in `CONFIG.anomalyMonitorArn` (`lib/config.ts`), and deploy Baseline.
