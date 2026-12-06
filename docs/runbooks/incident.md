# Incident runbook

One page: what to do first. Every change to AWS needs James's OK, one action at a time. The longer
procedures are in `restore.md`, "Secrets and forensics". Slugs: `opendoor`, `packwright`,
`resumeiq`, `folio`. Cluster `portfolio`, service `<slug>`.

```sh
aws sso login --profile portfolio
export AWS_PROFILE=portfolio
ID=$(aws ec2 describe-instances --filters Name=tag:aws:cloudformation:stack-name,Values=PortfolioApps \
  Name=instance-state-name,Values=pending,running,stopping,stopped \
  --query 'Reservations[].Instances[].InstanceId' --output text)
aws ssm start-session --target "$ID"   # a shell on the server (there is no SSH)
```

Read and write `/portfolio/*` parameters from your laptop, never the server shell (its role is
denied them). **A redeploy** is the app's CI workflow run by hand on `main` (Actions, "Run
workflow"; Phase 3), which James approves in `production`. No fake commit.

## AI spend spike

1. **Instant backstop** (first, if money is moving fast): in the Anthropic Console, **disable** the
   app's API key in its workspace (`Open Door`, `Packwright`, `Resume IQ`, or `Folio`). Disabling is
   reversible. Do not archive the workspace: that cannot be undone and revokes all its keys.
   For Folio, OpenAI's project hard limit is the other backstop.
2. **Clean off switch** (the landing page then shows the free path, not live AI that fails):
   ```sh
   aws ssm put-parameter --name /portfolio/<slug>/AI_MONTHLY_BUDGET_USD --type String --value 0 --overwrite
   aws ecs update-service --cluster portfolio --service <slug> --force-new-deployment
   aws ecs wait services-stable --cluster portfolio --services <slug>
   ```
   Folio deploys stop-then-start, so it is down briefly. The cause: `aws logs tail /portfolio/<slug> --since 6h`.
3. Turn it back on: re-enable the key, put the budget back (Open Door 20, the others 10), and
   force a new deployment again.

## Leaked secret

1. Make a new value at its source (Anthropic, Cloudflare Turnstile, Atlas, OpenAI, Voyage, Unsplash),
   or for a random key `openssl rand -hex 32` (hex: safe inside a URL). **Not** for Open Door's
   keyring, a database login, or the PostgreSQL superuser: use `restore.md`, "Secrets and forensics".
2. Store it on your laptop, off the screen and out of shell history (type per `docs/secrets.md`):
   ```sh
   read -rs V && aws ssm put-parameter --name /portfolio/<slug>/<NAME> --type SecureString --value "$V" --overwrite; unset V
   ```
3. Revoke the old value at its source, then restart (scheduled jobs pick it up on their next run):
   `aws ecs update-service --cluster portfolio --service <slug> --force-new-deployment`.
- **An AWS access key:** make it inactive now, then follow `restore.md`, "A leaked AWS access key":
  `aws iam update-access-key --user-name <user> --access-key-id <AKIA...> --status Inactive`.

## App compromised or defaced

1. `aws ecs update-service --cluster portfolio --service <slug> --desired-count 0`.
   A live app's subdomain fails over to the fallback page in about 3 minutes. Other apps are unaffected.
2. Investigate: `aws logs tail /portfolio/<slug> --since 24h`, the ALB access logs (prefix `alb/`
   in the load balancer's log bucket), and CloudTrail (`restore.md`, "After a compromised deploy").
3. If data was changed, restore `/data` (`restore.md`, "Restore the data volume"). The snapshots
   cover PostgreSQL and Folio's files only, not Atlas.
4. Fix, redeploy through the app's workflow, then `--desired-count 1`.

## A compromised deploy of one app

Per the 2026-11-22 decision, treat the shared server, and so every app, as reached: a task
definition from any deploy role can mount host paths. Contain first:

1. **Approve no pending `production` deployment.** That blocks new OIDC sessions only if the
   attacker is not in your GitHub account (you are the reviewer and `prevent_self_review` is false,
   so a compromised account can approve its own deployment). Stronger: disable the repo's CI
   workflow (Actions, the workflow, "Disable workflow"). Also "Revoke active sessions" on IAM role
   `<slug>-deploy`: it ends sessions already issued (at most 1 hour old), not new ones.
2. **Block every deploy role on the AWS side, which does not depend on GitHub.** Any deploy role can
   register task definitions in any family, so apply it to every `<slug>-deploy` role:
   ```sh
   for s in opendoor packwright resumeiq folio; do
     aws iam put-role-policy --role-name "$s-deploy" --policy-name contain \
       --policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Deny","Action":"*","Resource":"*"}]}'
   done
   ```
   An explicit Deny applies immediately, to new and existing sessions. CloudFormation leaves an
   inline policy it did not create alone, so a later deploy will not remove it by surprise. Remove
   it only after recovery and with James's OK:
   `aws iam delete-role-policy --role-name <slug>-deploy --policy-name contain` for each.
3. **Stop what runs:** scale the app to 0 (above); pause the scheduled jobs (`patching.md`, "Pause
   and resume the scheduled jobs"); list every task with `aws ecs list-tasks --cluster portfolio`
   (stop strays with `aws ecs stop-task --cluster portfolio --task <arn>`); and in a server shell
   `sudo docker ps` for containers ECS does not list.
4. Then look, revoke, and rotate: `restore.md`, "After a compromised deploy".

## A deploy's smoke test failed

`deploy.sh` exits 1 when its smoke test fails after the service was updated. It writes no job
revision, but the new version keeps serving: the circuit breaker only rolls back tasks that fail
health checks.

1. Read the failing check in the Actions log.
2. Find the last good web revision. Do not take the second-newest: a revision registered by a
   deploy whose setup failed never served. The last good one has an image tag starting with the
   SHA of the last `main` commit whose Actions run was green (tags are `<sha>-<run_id>-<run_attempt>`). List the
   candidates, then check each:
   ```sh
   aws ecs list-task-definitions --family-prefix <slug>-web --sort DESC --max-items 5
   aws ecs describe-task-definition --task-definition <slug>-web:<n> --query 'taskDefinition.containerDefinitions[].image'
   ```
3. If the release's setup task ran a migration, check the old version works with the new schema
   (for example, a new `NOT NULL` column without a database default breaks the old code's inserts).
   If it does not, fix forward instead of rolling back.
4. Roll back, always with the full revision ARN, and wait:
   ```sh
   aws ecs update-service --cluster portfolio --service <slug> \
     --task-definition arn:aws:ecs:us-east-1:<account>:task-definition/<slug>-web:<previous>
   aws ecs wait services-stable --cluster portfolio --services <slug>
   ```
5. Re-run the smoke test by hand, from the app repo, or check the app's readiness path:
   ```sh
   ALB_DNS_NAME=$(aws ssm get-parameter --name /portfolio/infra/alb-dns-name --query Parameter.Value --output text) deploy/smoke.sh
   ```
6. No `PortfolioApps` deploy is needed: the job revisions were never written. Fix forward with a
   new commit on `main`.

## AWS bill spike

1. The email is from `portfolio-anomalies-5-usd` (daily, $5 or more) or the `portfolio-monthly`
   budget ($95, forecast or actual). Follow its link to Cost Explorer; group by Service, then Usage type.
2. If the server is the cause, or you cannot tell yet: `aws ec2 stop-instances --instance-ids "$ID"`.
   Every app goes down (live apps fail over), and `portfolio-server-data-disk-high` alarms (no data
   counts as a breach). The ALB, public IPv4, and WAF keep billing. Start it with
   `aws ec2 start-instances --instance-ids "$ID"`, then run the checks in `patching.md`.
3. No anomaly emails ever? Check AWS's `Default-Services-Monitor` exists (`restore.md`, "Never delete").

## What each email means

| Email (alarm or rule) | Means | First check |
|---|---|---|
| `<slug>-no-healthy-host` | No healthy task behind that app (live apps only); drives failover | `aws ecs describe-services --cluster portfolio --services <slug> --query 'services[0].events[:5].message'` |
| `portfolio-alb-5xx` | The load balancer itself returns 5xx | Is the server up? Then target health (below) |
| `<slug>-target-5xx` | That app answered 10 or more 5xx in each of two 5-minute periods (live apps only); the app is up but failing | `aws logs tail /portfolio/<slug> --since 15m --filter-pattern ERROR` |
| `opendoor-sandbox-day-limit` | Open Door's 1,000 sandbox starts for the UTC day are used up; new visitors see "come back tomorrow" until midnight UTC, existing sandboxes keep working | Is it one actor? `aws logs tail /portfolio/opendoor --since 1h --filter-pattern '"POST /api/v1/sandboxes"'`, then the WAF's blocked requests |
| `portfolio-server-status-check-system` | AWS host fault; EC2 recovers the instance | The checks in `patching.md` |
| `portfolio-server-status-check-instance` | The OS is unresponsive; EC2 reboots it | The checks in `patching.md` |
| `portfolio-server-cpu-credits-low` | Under 100 credits (standard credits) | Expected for about 4 hours after a new instance. Otherwise `sudo docker stats --no-stream` |
| `portfolio-server-memory-high` | Memory over 85% | `sudo docker stats --no-stream` |
| `portfolio-server-data-disk-high` | `/data` over 80%, **or `/data` not mounted** (or the server stopped) | `findmnt /data` first, then `df -h /data` |
| `portfolio-server-root-disk-high` | `/` over 80% | `df -h /` and `sudo docker system df` |
| `portfolio-data-snapshot-failed` | A daily DLM snapshot failed | `aws dlm get-lifecycle-policies` |
| `portfolio-jobs-target-errors` | Scheduler could not launch a job in `portfolio-jobs` | `aws scheduler list-schedules --group-name portfolio-jobs` |
| `portfolio-scheduled-job-failed` | A scheduled job exited non-zero | `aws logs tail /portfolio/<slug> --since 2h` |
| `portfolio-scheduled-job-failed-to-start` | A scheduled job could not start | The stop reason in the email. A placement failure (for example no memory left) creates no task, so it may send no email; it may show only in `portfolio-jobs-target-errors` (unverified) |
| `portfolio-postgres-stopped` | The PostgreSQL task stopped | One per restart or deploy is expected. Repeating: `aws logs tail /portfolio/postgres --since 30m` |

Target health for one app:
`aws elbv2 describe-target-health --target-group-arn "$(aws elbv2 describe-target-groups --names <slug> --query 'TargetGroups[0].TargetGroupArn' --output text)"`.
