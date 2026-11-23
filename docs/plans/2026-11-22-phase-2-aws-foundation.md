# Phase 2: AWS Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build, in AWS CDK, the shared hosting the four portfolio apps deploy onto: the account baseline, one EC2 server running ECS with PostgreSQL, one load balancer behind a firewall, a fallback site, per-app deploy slots, alarms, and budgets. Apply it to the account one stack at a time, with James's OK for each; Claude runs the deploys.

**Architecture:** Three CDK stacks in this repo, joined only through SSM String parameters under `/portfolio/infra/*` (no CloudFormation exports, so no stack blocks another's teardown):
- **`PortfolioBaseline`:** the account-wide pieces. That's the alert topic, CloudTrail, Access Analyzer, Cost Anomaly Detection, the budget, the GitHub OIDC provider, and the portfolio site's deploy role.
- **`PortfolioLongLived`:** what survives a teardown. That's the certificate, the retained data volume and its snapshots, the fallback site, and (from Phase 3) each live app's DNS failover pair.
- **`PortfolioApps`:** the replaceable part. That's the VPC, the server, the ECS cluster, PostgreSQL, the load balancer and firewall, one deploy slot per app, and the alarms.

Each app's ECS service, task definitions, and scheduled jobs are created in Phase 3 by that app's own deploy workflow and a small CDK change. Phase 2 builds everything they plug into.

**Tech Stack:** AWS CDK v2 (TypeScript, `aws-cdk-lib` latest 2.x at Task 1, pinned exactly), Node 24, Vitest with `aws-cdk-lib/assertions`, AWS CLI v2.

**Spec:** `docs/design/2026-11-18-portfolio-apps-aws-deployment-design.md` (sections 5.2 layer 1 and 5, 5.3, 5.5, 5.7, 5.9 step 1, 5.10). Also `PLAN.md` (Phase 2 scope and the "Notes from the Phase 1 PR reviews"), and the apps' deploy notes: `open-door/docs/DEPLOY.md`, `smart-resume-builder/docs/DEPLOYMENT.md`, `brand-content-studio/docs/DEPLOY.md`, and the "Deferred to Phase 2/3" list in `packwright/docs/plans/2026-11-19-portfolio-demo-readiness.md`.

## Global Constraints

- **Approval stops.** Every `git commit`, `git push`, PR, and repo creation needs James's explicit OK, one action at a time. **Every AWS change needs James's OK:** each `cdk deploy`, each CLI command that changes the account, and each console change. The chat shows `cdk diff` and waits. **Claude runs the commands** (`cdk deploy`, the AWS CLI, `gh`) once James says yes to that one action (James, 2026-11-22: he wants Claude to carry as much of this as it can). James does only what needs him in person: browser sign-ins and MFA, typing secret values, and the Anthropic, Cloudflare, Atlas, and OpenAI consoles.
- **No paid AI runs.** Nothing in this phase calls Anthropic, OpenAI, or Voyage.
- **No secret values** in the repo, in chat, or in logs. SecureStrings are typed into SSM by James. The alert email address is passed at synth time as `ALERT_EMAIL` and never committed.
- **Writing:** American English, and no em dashes anywhere: code, comments, docs, commit text.
- **Region** `us-east-1`. **Domain** `jameslittlefield.net`, whose hosted zone is already in Route 53.
- **Server:** standalone `ec2.Instance` (not an Auto Scaling group), `t3a.medium`, the ECS-optimized Amazon Linux 2023 AMI **pinned by ID** in `lib/config.ts`, CPU credits `standard`, root 30 GB gp3 encrypted, Elastic IP, IMDSv2 required with hop limit 1, no SSH (Session Manager only), 2 GB swap.
- **Data volume:** 20 GB gp3, encrypted, `RETAIN`, mounted at `/data`, daily Data Lifecycle Manager snapshots keeping 7.
- **ECS:** one cluster named `portfolio`, bridge networking with dynamic host ports. The instance security group allows TCP 32768 to 65535 from the load balancer's security group only.
- **PostgreSQL 17 with pgvector:** listens on `172.17.0.1:5432` only, `scram-sha-256`, data at `/data/postgres`, stop-then-start deploys (minimum 0%, maximum 100%), 256/512 MiB.
- **Load balancer:** one internet-facing ALB in exactly 2 subnets, idle timeout 120 s, TLS policy `ELBSecurityPolicy-TLS13-1-2-2021-06`, HTTP redirected to HTTPS, default action a fixed 404, certificate `*.jameslittlefield.net`, access logs to S3 kept 14 days.
- **WAF:** three rate-based rules over 5-minute windows (general about 2,000 per IP; expensive POST paths about 100 per IP; Anthropic's ranges their own higher limit), with Anthropic's ranges excluded from the first two. **No AWS managed rule groups.**
- **Anthropic's outbound ranges:** `160.79.104.0/21` and `153.61.208.0/20`.
- **Secrets:** SSM SecureString under `/portfolio/<slug>/*`. Each app's roles can read only its own prefix.
- **Logs** kept 14 days. Container Insights off. ECR keeps the last 5 images, scan on push.
- **Budget alert:** a forecast above $95 a month.
- **Every bucket** is private, with Block Public Access on and server-side encryption. The fallback bucket is read only through CloudFront origin access control.

## Review Focus

1. **A routine `cdk deploy` replacing the server or wiping the data volume** (an AMI that moves, user data edited, a volume without `RETAIN`). Expected: the instance's image is a literal AMI ID, user data changes never replace it, and the volume survives stack deletion. Tested in Tasks 4 (the volume's `Retain` policies) and 6 (the literal AMI ID); Task 6 sets `userDataCausesReplacement: false`.
2. **A reboot or re-run formatting a data volume that already holds data.** Expected: the mount script formats only a device with no filesystem, and boot continues if the volume is late (`nofail`). Tested in Task 5.
3. **One app's outage moving another app's subdomain to the fallback.** Expected: each app has its own alarm and health check, and every primary alias has Evaluate Target Health off. Tested in Task 10.
4. **The firewall blocking real visitors or Anthropic's connector traffic:** photo uploads over 8 KB, or claude.ai calling Packwright's `/mcp` from Anthropic's ranges. Expected: no managed rule groups, the first two rules exclude Anthropic's ranges, and the expensive-path rule counts only POSTs, so `GET /api/audit/status` is never counted. Tested in Task 8.
5. **One repo's deploy reaching another app.** Expected: each deploy role trusts only its repo's `production` environment, pushes only to its own ECR repository, and passes only its own two roles. Tested in Task 9.

---

## File Structure

```
portfolio-infra/
  .gitignore  .nvmrc  package.json  tsconfig.json  vitest.config.ts  cdk.json
  bin/portfolio.ts                 the CDK app: the three stacks, in order
  lib/config.ts                    every fixed value (region, AZs, AMI, CIDR, domain, zone id)
  lib/apps.ts                      AppSpec and the four apps
  lib/shared-params.ts             names of the /portfolio/infra/* parameters
  lib/baseline-stack.ts
  lib/long-lived-stack.ts
  lib/apps-stack.ts
  lib/constructs/user-data.ts      the server's boot script, as a pure function
  lib/constructs/server.ts         instance (metadata options on the instance), EIP, volume attachment, instance alarms
  lib/constructs/postgres.ts       PostgreSQL task definition and service
  lib/constructs/edge.ts           ALB, listeners, access logs
  lib/constructs/waf.ts            web ACL and its three rules
  lib/constructs/app-slot.ts       one app's ECR, logs, roles, deploy role, target group, rule, alarm
  lib/constructs/fallback-site.ts  bucket, CloudFront, viewer-request function, pages
  lib/constructs/failover-record.ts one app's Route 53 failover pair
  fallback/function.js             CloudFront Function source
  fallback/site/<slug>.html        one "back shortly" page per app
  test/*.test.ts                   one file per construct or stack
  docs/secrets.md                  every SecureString each app expects, by name
  docs/runbooks/incident.md  docs/runbooks/restore.md  docs/runbooks/patching.md
```

### Shared definitions (used by every task)

`lib/apps.ts`:

```ts
export type AppSlug = 'opendoor' | 'packwright' | 'resumeiq' | 'folio'

export interface AppSpec {
  slug: AppSlug
  repo: string               // GitHub repo, owner/name
  host: string               // full hostname
  containerPort: number
  livenessPath: string       // target group health check
  deregistrationDelaySeconds: number
  listenerPriority: number
  stateful: boolean          // Phase 3: stop-then-start deploys
  expensivePaths: string[]   // WAF regexes on the URI path, POST only
  live: boolean              // Phase 3 flips this when the app goes live
}
```

| slug | repo | port | liveness | dereg | priority | stateful | expensive POST paths (regex) |
|---|---|---|---|---|---|---|---|
| `opendoor` | `musicteachj/open-door` | 8000 | `/api/v1/health/live` | 90 | 10 | no | `^/api/v1/sandboxes$`, `^/api/v1/assistant/conversations/[^/]+/turns$` |
| `packwright` | `musicteachj/packwright` | 3000 | `/health/live` | 90 | 20 | no | `^/api/audit/`, `^/api/labels/(upc-a\|ghs\|us-food)/export$`, `^/mcp$` |
| `resumeiq` | `musicteachj/smart-resume-builder` | 8000 | `/health` | 120 | 30 | no | `^/api/ai/`, `^/api/demo/start$` |
| `folio` | `musicteachj/brand-content-studio` | 8000 | `/api/health/live` | 90 | 40 | yes | `^/api/workspaces/[^/]+/generate/`, `^/api/workspaces/[^/]+/templates/[^/]+/(ai-fill\|fill-from-document)$`, `^/api/workspaces/[^/]+/brand/extract$`, `^/api/auth/demo-login$` |

The host is `<slug>.jameslittlefield.net`. Every app starts with `live: false`. Export `APPS: readonly AppSpec[]`.

`lib/shared-params.ts` exports `PARAM` with these names:

| Key | Name | Written by |
|---|---|---|
| `alertsTopicArn` | `/portfolio/infra/alerts-topic-arn` | Baseline |
| `certificateArn` | `/portfolio/infra/certificate-arn` | LongLived |
| `dataVolumeId` | `/portfolio/infra/data-volume-id` | LongLived |
| `fallbackDomain` | `/portfolio/infra/fallback-domain` | LongLived |
| `albDnsName` | `/portfolio/infra/alb-dns-name` | Apps |
| `albZoneId` | `/portfolio/infra/alb-canonical-zone-id` | Apps |
| `vpcCidr` | `/portfolio/infra/vpc-cidr` | Apps |
| `clusterName` | `/portfolio/infra/cluster-name` | Apps |

A stack reads another's value with `ssm.StringParameter.valueForStringParameter(this, PARAM.x)`, which resolves at deploy time and creates no export.

`lib/config.ts` exports `CONFIG`:

```ts
{
  region: 'us-east-1',
  primaryAz: 'us-east-1a',      // the server and the data volume; confirmed in Task 2
  secondaryAz: 'us-east-1b',    // the ALB's second subnet only
  domain: 'jameslittlefield.net',
  hostedZoneId: '<filled in Task 2>',
  amiId: '<filled in Task 2>',  // ECS-optimized AL2023, x86_64
  instanceType: 't3a.medium',
  vpcCidr: '10.20.0.0/16',
  githubOwner: 'musicteachj',
  portfolioBucket: 'jameslittlefield.net',
  portfolioDistributionId: '<filled in Task 2>',
  anthropicRanges: ['160.79.104.0/21', '153.61.208.0/20'],
  monthlyBudgetUsd: 95,
}
```

---

### Task 1: The CDK project and the repo's first commit

**Files:**
- Create: `.gitignore`, `.nvmrc` (`24`), `package.json`, `tsconfig.json`, `vitest.config.ts`, `cdk.json`, `bin/portfolio.ts`, `lib/config.ts`, `lib/apps.ts`, `lib/shared-params.ts`, `test/apps.test.ts`
- Modify: `README.md` (how to install, test, synth, diff, deploy)

**Interfaces:**
- Produces: `APPS`, `AppSpec`, `AppSlug`, `CONFIG`, `PARAM` exactly as in "Shared definitions". `bin/portfolio.ts` creates no stacks yet.

- [x] **Step 1:** `npm init`, then install pinned, exact versions: `aws-cdk-lib`, `constructs`, `aws-cdk` (the CLI, as a dev dependency, run with `npx cdk`), `typescript`, `vitest`, `@types/node`. Scripts: `test` (`vitest run`), `typecheck` (`tsc --noEmit`), `synth` (`cdk synth --quiet`). `.gitignore` covers `node_modules`, `cdk.out`, `.env*`, `cdk.context.json`.
- [x] **Step 2: Write the failing test** `test/apps.test.ts`:
  - `'lists the four apps with unique slugs, hosts, and listener priorities'`: 4 entries; slugs `['opendoor','packwright','resumeiq','folio']`; every host is `${slug}.jameslittlefield.net`; priorities are unique.
  - `'starts with no app live'`: `APPS.every(a => !a.live)`.
  - `'every expensive path is a valid anchored regex of at most 200 characters, and there are at most 10 in all'` (WAF's limit for one regex pattern set): each compiles with `new RegExp`, starts with `^`, and the total count is at most 10.
  - `'keeps Anthropic out of no rule by accident'`: `CONFIG.anthropicRanges` equals `['160.79.104.0/21','153.61.208.0/20']`.
- [x] **Step 3:** Run `npm test`. Expected: FAIL (no modules).
- [x] **Step 4:** Write `lib/apps.ts`, `lib/config.ts` (with the three `<filled in Task 2>` placeholders as empty strings and a comment saying so), and `lib/shared-params.ts`.
- [x] **Step 5:** Run `npm test && npm run typecheck`. Expected: PASS.
- [x] **Step 6: Stop (first commit).** `portfolio-infra` has never been committed. Show `git status` and the proposed message, `chore: start the portfolio infrastructure repo`, which includes `PLAN.md`, `docs/`, and this project. Wait for James's OK, then `git init -b main`, add, and commit.
- [x] **Step 7: Stop (GitHub).** Propose `gh repo create musicteachj/portfolio-infra --private --source . --push`. Wait for James's OK before running it, and turn on secret scanning and push protection afterwards with his OK. Done 2026-11-22: repo created private and pushed. Secret scanning and push protection are not offered for a private repo on a personal account (the API returns no `security_and_analysis`), so that part is skipped.

---

### Task 2: Account setup (no code)

Claude runs every command it can, each AWS change after James's OK. James does the console steps marked **(James)** and the browser sign-ins.

- [x] **Step 1 (James): An admin identity that isn't root.** In the console, enable **IAM Identity Center**. It creates an organization with this account as its management account, at no cost. Create a user for James with MFA required, and give it the `AdministratorAccess` permission set on this account. From here on, James signs in through the access portal, not as root.
- [x] **Step 2: Tools.** Claude installs AWS CLI v2 (`brew install awscli` if Homebrew is present, otherwise the macOS `.pkg` from AWS), with James's OK. James runs `aws configure sso` (it opens a browser sign-in) with profile name `portfolio`, region `us-east-1`. Check with `aws sts get-caller-identity --profile portfolio`, which should name the Identity Center role, not root.
- [x] **Step 3: Facts for `lib/config.ts`.** These are read-only:
  - `aws ssm get-parameter --name /aws/service/ecs/optimized-ami/amazon-linux-2023/recommended/image_id --query Parameter.Value --output text` gives `amiId`.
  - `aws route53 list-hosted-zones-by-name --dns-name jameslittlefield.net --query 'HostedZones[0].Id'` gives `hostedZoneId` (without the `/hostedzone/` prefix).
  - `aws ec2 describe-instance-type-offerings --location-type availability-zone --filters Name=instance-type,Values=t3a.medium --query 'InstanceTypeOfferings[].Location'` must include `us-east-1a` and `us-east-1b`. If it doesn't, pick two listed zones.
  - The portfolio's CloudFront distribution ID, from the console or `aws cloudfront list-distributions --query "DistributionList.Items[?contains(Aliases.Items, 'jameslittlefield.net')].Id"`. It goes in `portfolioDistributionId`.

  Fill them in, run `npm test`, and **stop for a commit** (`chore: pin the AMI, zone, and distribution`).
- [x] **Step 4: EBS encryption by default** (an AWS change, so it needs OK): `aws ec2 enable-ebs-encryption-by-default --profile portfolio`. The CDK volumes are also encrypted explicitly, so this covers anything created outside CDK.
- [x] **Step 5: CDK bootstrap** (an AWS change, so it needs OK): `npx cdk bootstrap aws://<account>/us-east-1 --profile portfolio`.
- [x] **Step 6 (James): The PostgreSQL superuser password:** James creates the SecureString `/portfolio/postgres/superuser-password` from `openssl rand -base64 32` in the console's Parameter Store page. The value never appears in chat.

---

### Task 3: The baseline stack

**Files:**
- Create: `lib/baseline-stack.ts`, `test/baseline-stack.test.ts`
- Modify: `bin/portfolio.ts` (add `new BaselineStack(app, 'PortfolioBaseline', { env, alertEmail: process.env.ALERT_EMAIL })`)

**Interfaces:**
- Produces: `class BaselineStack extends Stack` with props `{ alertEmail: string | undefined }`. Synth throws `'ALERT_EMAIL is required'` when it's missing. Writes `PARAM.alertsTopicArn`. Exposes `githubOidcProvider: iam.OpenIdConnectProvider` (only for its own portfolio role; the Apps stack imports the provider by ARN, `arn:aws:iam::<account>:oidc-provider/token.actions.githubusercontent.com`).

- [x] **Step 1: Write the failing tests** (`alertEmail: 'test@example.com'`, account `111111111111`):
  - `'emails alerts from one topic'`: one `AWS::SNS::Topic` named `portfolio-alerts`, one email subscription, and an `AWS::SSM::Parameter` named `/portfolio/infra/alerts-topic-arn`.
  - `'refuses to synth without an alert address'`: `alertEmail: undefined` throws `/ALERT_EMAIL is required/`.
  - `'records every management event to a private bucket kept 90 days'`: one `AWS::CloudTrail::Trail` with `IsMultiRegionTrail: true`, `IncludeGlobalServiceEvents: true`, `EnableLogFileValidation: true`; its bucket has all four Block Public Access settings true, encryption on, and a lifecycle rule expiring objects after 90 days.
  - `'runs an account Access Analyzer'`: `AWS::AccessAnalyzer::Analyzer` with `Type: 'ACCOUNT'`.
  - `'watches for cost anomalies and the monthly forecast'`: an `AWS::CE::AnomalyMonitor` (`MonitorType: 'DIMENSIONAL'`, `MonitorDimension: 'SERVICE'`); an `AWS::CE::AnomalySubscription` with `Frequency: 'DAILY'`, an email subscriber, and a threshold expression on `ANOMALY_TOTAL_IMPACT_ABSOLUTE` at 5; an `AWS::Budgets::Budget` with `BudgetLimit.Amount: 95`, `TimeUnit: 'MONTHLY'`, `BudgetType: 'COST'`, and notifications for `FORECASTED` and `ACTUAL` above 100%.
  - `'trusts GitHub for the portfolio site, and only its production environment on main'`: one `AWS::IAM::OIDCProvider` for `https://token.actions.githubusercontent.com` with client ID `sts.amazonaws.com`. A role named `portfolio-site-deploy` whose trust has `token.actions.githubusercontent.com:aud` = `sts.amazonaws.com` and `token.actions.githubusercontent.com:sub` = `repo:musicteachj/portfolio:environment:production` (`StringEquals`, no wildcard).
  - `'lets the portfolio role touch only its bucket and its distribution'`: the role's policy allows `s3:ListBucket` on `arn:aws:s3:::jameslittlefield.net`; `s3:GetObject`, `s3:PutObject`, `s3:DeleteObject` on `arn:aws:s3:::jameslittlefield.net/*`; `cloudfront:CreateInvalidation` and `cloudfront:GetInvalidation` on `arn:aws:cloudfront::111111111111:distribution/<CONFIG.portfolioDistributionId>`; and nothing on `*`.
- [x] **Step 2:** Run `npx vitest run test/baseline-stack.test.ts`. Expected: FAIL.
- [x] **Step 3:** Implement `BaselineStack`. Before writing the S3 actions, read `my-portfolio/scripts/deploy-s3.mjs` and match them to what it calls. If it needs another S3 action, add it to both the test and the policy, on the bucket only.
- [x] **Step 4:** Run the tests and `ALERT_EMAIL=test@example.com npm run synth`. Expected: PASS.
- [x] **Step 5: Stop (commit):** `feat: the account baseline stack`.

---

### Task 4: The long-lived stack: certificate, data volume, snapshots

**Files:**
- Create: `lib/long-lived-stack.ts`, `test/long-lived-stack.test.ts`
- Modify: `bin/portfolio.ts`

**Interfaces:**
- Produces: `class LongLivedStack extends Stack`. Writes `PARAM.certificateArn` and `PARAM.dataVolumeId`. The fallback site (Task 10) and failover records (Task 10) are added to this stack later.

- [x] **Step 1: Write the failing tests:**
  - `'issues the wildcard certificate by DNS'`: `AWS::CertificateManager::Certificate` with `DomainName: '*.jameslittlefield.net'`, `ValidationMethod: 'DNS'`, and the hosted zone from `CONFIG.hostedZoneId`.
  - `'keeps the data volume through anything'`: one `AWS::EC2::Volume` with `Size: 20`, `VolumeType: 'gp3'`, `Encrypted: true`, `AvailabilityZone: CONFIG.primaryAz`, `DeletionPolicy` and `UpdateReplacePolicy` both `Retain`, and the tag `portfolio:data` = `true`.
  - `'snapshots the data volume daily and keeps 7'`: `AWS::DLM::LifecyclePolicy`, `State: 'ENABLED'`, targeting the tag `portfolio:data=true`, one schedule with `Interval: 24`, `IntervalUnit: 'HOURS'`, `RetainRule.Count: 7`.
  - `'publishes the certificate and the volume for the other stacks'`: SSM parameters named `PARAM.certificateArn` and `PARAM.dataVolumeId`.
  - `'creates no CloudFormation exports'`: `Object.keys(template.toJSON().Outputs ?? {})` has no entry with an `Export`.
- [x] **Step 2:** Run it. Expected: FAIL.
- [x] **Step 3:** Implement. Use `HostedZone.fromHostedZoneAttributes` with `CONFIG.hostedZoneId` (no context lookups). Give the DLM role the AWS managed policy `service-role/AWSDataLifecycleManagerServiceRole`. Set `RemovalPolicy.RETAIN` on the certificate too.
- [x] **Step 4:** Run the tests and the synth. Expected: PASS.
- [x] **Step 5: Stop (commit):** `feat: the long-lived stack with the retained data volume`.

---

### Task 5: The server's boot script

**Files:**
- Create: `lib/constructs/user-data.ts`, `test/user-data.test.ts`

**Interfaces:**
- Produces: `export function bootScript(opts: { clusterName: string; dataVolumeId: string; region: string }): string[]`. Each element is one shell line, run as root under `set -euo pipefail`. `dataVolumeId` may be a CDK token, so the script uses it only inside strings.

What the script does, in order:
1. Writes `ECS_CLUSTER=<clusterName>`, `ECS_ENABLE_TASK_IAM_ROLE=true`, `ECS_ENABLE_TASK_IAM_ROLE_NETWORK_HOST=true`, `ECS_CONTAINER_STOP_TIMEOUT=120s`, `ECS_DISABLE_PRIVILEGED=true` (no task may run privileged, even one a deploy role registers) to `/etc/ecs/ecs.config`, written whole so a re-run never duplicates lines.
2. Installs the systemd unit `block-imds-from-containers.service` (`Before=ecs.service`, `After=docker.service`, `Requires=docker.service`, `WantedBy=multi-user.target`), before anything that can fail. It runs two guarded rules (`iptables -C ... || iptables -I ...`): a `DOCKER-USER` rule dropping `-i docker+ -d 169.254.169.254/32`, and an `OUTPUT` rule dropping `-d 169.254.169.254/32 -m owner --uid-owner 999` (host-network containers such as PostgreSQL bypass `DOCKER-USER`, and their postgres user is host uid 999). It's enabled with `--now --no-block`. The ECS credential address `169.254.170.2` is left alone.
3. Installs the per-boot script `/usr/local/sbin/portfolio-data-mounted-attribute` and the unit `portfolio-data-mounted-attribute.service` (`After=local-fs.target data.mount`, `Before=ecs.service`). The script waits up to 60 s for `/data` to be a mount point, then rewrites the one `ECS_INSTANCE_ATTRIBUTES` line in `ecs.config` to `{"data-mounted":"true"}` or `"false"`. The unit is enabled without `--now`; the first boot runs the script directly in step 7.
4. Waits up to 300 s for `/dev/disk/by-id/nvme-Amazon_Elastic_Block_Store_<volume id without the dash>` (the attachment can lag the instance). If it never appears, it logs an error and skips steps 5 and 6.
5. **Formats only an empty device:** `blkid -p <dev>` exit 0 means a filesystem exists, and only exit 2 (no signature) runs `mkfs.xfs -L pfolio-data <dev>` and `udevadm settle`. Any other exit code logs an error and skips the format, the mount, and the folders.
6. When the device is usable: adds `LABEL=pfolio-data /data xfs defaults,nofail 0 2` to `/etc/fstab` once (guarded by `grep -q`), runs `mkdir -p /data`, then `mountpoint -q /data || mount /data || true` (`mount /data`, not `mount -a`). Only if `/data` is then a mount point does it create `/data/postgres` (owner `999:999`, mode `700`), and `/data/folio/storage` and `/data/folio/chroma` (owner `10001:10001`); otherwise it logs an error.
7. Runs the attribute script now (the data folders exist by this point), then `systemctl try-restart ecs --no-block` in case the ECS agent is already running.
8. Creates a 2 GiB `/swapfile` once (`dd if=/dev/zero ... bs=1M count=2048`, mode `600`, `mkswap`), runs `swapon` unless it's already on, and adds an fstab line once.
9. Installs `amazon-cloudwatch-agent` with `dnf` and writes its config: `run_as_user: root` (a package-created host user could hold uid 999, which the IMDS `OUTPUT` rule drops, and the agent needs IMDS), `mem_used_percent`, plus `disk_used_percent` for the paths `/` and `/data`, every 60 s, with `append_dimensions` `InstanceId` and `drop_device: true`. Then starts it with `amazon-cloudwatch-agent-ctl -a fetch-config`.

- [x] **Step 1: Write the failing tests:**
  - `'joins the cluster with task roles on'`: contains `ECS_CLUSTER=portfolio` and `ECS_ENABLE_TASK_IAM_ROLE=true`.
  - `'never formats a volume that already has a filesystem'`: the script captures `rc=0; blkid -p ... || rc=$?`, runs `mkfs.xfs` only under `if [ "$rc" -eq 2 ]`, and no line runs `mkfs` unguarded (or with `-f`).
  - `'mounts /data by label with nofail'`: contains `LABEL=pfolio-data /data xfs defaults,nofail`.
  - `'adds the fstab and swap lines only once'`: both appends are guarded by `grep -q`.
  - `'gives the stateful apps their own folders'`: contains `chown 999:999 /data/postgres` and `chown -R 10001:10001 /data/folio`.
  - `'keeps containers away from the instance metadata, not from task credentials'`: contains `-d 169.254.169.254/32 -j DROP`, and no line mentions `169.254.170.2`.
  - `'reports memory and both disks'`: the agent config parses as JSON and names `mem_used_percent`, `disk_used_percent`, `/`, and `/data`.
  - `'is idempotent when run twice'`: run the generated script with `bash -n` (syntax check) through `child_process.execFileSync`.
- [x] **Step 2:** Run it. Expected: FAIL.
- [x] **Step 3:** Implement `bootScript`.
- [x] **Step 4:** Run it. Expected: PASS.
- [x] **Step 5: Stop (commit):** `feat: the server boot script`.

---

### Task 6: The Apps stack: network, server, cluster

**Files:**
- Create: `lib/apps-stack.ts`, `lib/constructs/server.ts`, `test/server.test.ts`, `test/apps-stack.test.ts`
- Modify: `bin/portfolio.ts`

**Interfaces:**
- Consumes: `bootScript` (Task 5), `PARAM.dataVolumeId`, `PARAM.alertsTopicArn`.
- Produces: `class AppsStack extends Stack` with public `vpc`, `cluster: ecs.Cluster`, `server: Server`, `alerts: sns.ITopic`. `class Server extends Construct` with `instance: ec2.Instance`, `securityGroup: ec2.SecurityGroup`, and `elasticIp: ec2.CfnEIP`. Writes `PARAM.vpcCidr` and `PARAM.clusterName`.

- [x] **Step 1: Write the failing tests:**
  - `'builds a two-subnet public VPC with no NAT'`: `AWS::EC2::VPC` `CidrBlock: '10.20.0.0/16'`, exactly 2 `AWS::EC2::Subnet` (one in each of `CONFIG.primaryAz` and `CONFIG.secondaryAz`, both public), and 0 `AWS::EC2::NatGateway`.
  - `'pins the server so a deploy never replaces it'`: one `AWS::EC2::Instance` whose `ImageId` is the literal `CONFIG.amiId` (not a parameter or SSM reference), `InstanceType: 't3a.medium'`, `CreditSpecification.CPUCredits: 'standard'`, in the `CONFIG.primaryAz` subnet, with an encrypted 30 GB gp3 root.
  - `'requires IMDSv2 with a hop limit of 1'`: the instance's `MetadataOptions` has `HttpTokens: 'required'` and `HttpPutResponseHopLimit: 1`.
  - `'allows no SSH and accepts only the load balancer'`: the server's security group has no ingress on 22. Its only ingress is TCP 32768 to 65535 from a security group (filled by Task 7). This test asserts no `CidrIp` ingress at all.
  - `'attaches the retained volume and an Elastic IP'`: one `AWS::EC2::VolumeAttachment` whose `VolumeId` resolves the SSM parameter `/portfolio/infra/data-volume-id`, and one `AWS::EC2::EIP` with an association to the instance.
  - `'lets the server run ECS and Session Manager, and nothing more'`: the instance role has exactly the managed policies `service-role/AmazonEC2ContainerServiceforEC2Role`, `AmazonSSMManagedInstanceCore`, and `CloudWatchAgentServerPolicy`.
  - `'names the cluster portfolio, with Container Insights off'`: `AWS::ECS::Cluster` `ClusterName: 'portfolio'`, and its settings have `containerInsights: 'disabled'`.
  - `'alarms on the server'` (all to the alerts topic): `StatusCheckFailed_System` with an `arn:aws:automate:us-east-1:ec2:recover` action; `StatusCheckFailed_Instance` with `arn:aws:automate:us-east-1:ec2:reboot`; `CPUCreditBalance` below 100; `CWAgent` `mem_used_percent` above 85; `CWAgent` `disk_used_percent` above 80 for `path` `/data`.
- [x] **Step 2:** Run them. Expected: FAIL.
- [x] **Step 3:** Implement. The metadata options sit on the instance itself (`MetadataOptions` on `AWS::EC2::Instance`), with no launch template, because a `LaunchTemplate` on an instance is replace-on-update (decided in review, 2026-11-22). Set `userDataCausesReplacement: false`. The user data is `bootScript({ clusterName: 'portfolio', dataVolumeId, region })`. Use device name `/dev/sdf` for the attachment.
- [x] **Step 4:** Run the tests and the synth. Expected: PASS.
- [x] **Step 5: Stop (commit):** `feat: the server and the cluster`.

---

### Task 7: PostgreSQL on the server

**Files:**
- Create: `lib/constructs/postgres.ts`, `test/postgres.test.ts`
- Modify: `lib/apps-stack.ts`

**Interfaces:**
- Consumes: `cluster` (Task 6), and the SecureString `/portfolio/postgres/superuser-password` (Task 2 Step 6).
- Produces: `class Postgres extends Construct`. The address the apps use is `172.17.0.1:5432`. It's documented in `docs/secrets.md`, not exported.

The container: image `pgvector/pgvector:pg17` **pinned by digest** (the implementer looks it up with `docker buildx imagetools inspect pgvector/pgvector:pg17` and records the date). `networkMode: host`. `user: '999:999'`. Command: `postgres -c listen_addresses=172.17.0.1 -c password_encryption=scram-sha-256 -c log_statement=none`. Environment `POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256`. Secret `POSTGRES_PASSWORD` from the parameter. Bind mount `/data/postgres` to `/var/lib/postgresql/data`. Tmpfs at `/var/run/postgresql` and `/tmp`. Read-only root, all capabilities dropped, `dockerSecurityOptions: ['no-new-privileges']`, no `privileged`. `stopTimeout` 120. Memory reservation 256, limit 512. Health check `pg_isready -h 172.17.0.1 -U postgres`. Logs to a 14-day log group `/portfolio/postgres`.

The service is `ecs.CfnService`, named `postgres`, `LaunchType: 'EC2'`, `DesiredCount: 1`, `DeploymentConfiguration` `MinimumHealthyPercent: 0`, `MaximumPercent: 100`. It's L1 because the L2 `Ec2Service` expects capacity CDK manages, and this cluster's capacity is the standalone instance.

- [x] **Step 1: Write the failing tests:**
  - `'listens only on the Docker bridge'`: the container's command contains `listen_addresses=172.17.0.1`, and `NetworkMode` is `host`.
  - `'never runs two copies on one data folder'`: the service has `MinimumHealthyPercent: 0`, `MaximumPercent: 100`, `DesiredCount: 1`.
  - `'keeps its data on the retained volume'`: a host volume with `SourcePath: '/data/postgres'`, mounted at `/var/lib/postgresql/data`.
  - `'takes its password from SSM, never from plain environment'`: `Secrets` has `POSTGRES_PASSWORD` from an ARN ending `parameter/portfolio/postgres/superuser-password`, and no `Environment` entry holds `PASSWORD`.
  - `'is hardened'`: `ReadonlyRootFilesystem: true`, `LinuxParameters.Capabilities.Drop` includes `ALL`, `DockerSecurityOptions` includes `no-new-privileges`, `User: '999:999'`, and the image contains `@sha256:`.
  - `'logs no statements'`: the command contains `log_statement=none`.
- [x] **Step 2:** Run them. Expected: FAIL.
- [x] **Step 3:** Implement.
- [x] **Step 4: Check the container locally before trusting it.** Run the pinned image with the same flags (`--read-only`, `--tmpfs` for both paths, `--cap-drop ALL`, `--security-opt no-new-privileges`, `--user 999:999`, a temporary data directory owned by 999, and a throwaway password). Confirm `pg_isready` passes and `CREATE EXTENSION vector` works as the superuser. Use a free port: 5432 may be taken by another project, so don't stop anything you didn't start. Remove the container and the folder afterwards. If the read-only root or the dropped capabilities stop it from starting, report the error instead of loosening the flags silently.
- [x] **Step 5:** Run the tests. Expected: PASS.
- [x] **Step 6: Stop (commit):** `feat: PostgreSQL 17 with pgvector on the bridge`.

---

### Task 8: The load balancer and the firewall

**Files:**
- Create: `lib/constructs/edge.ts`, `lib/constructs/waf.ts`, `test/edge.test.ts`, `test/waf.test.ts`
- Modify: `lib/apps-stack.ts`

**Interfaces:**
- Consumes: `vpc`, `server.securityGroup` (Task 6), `PARAM.certificateArn`, `APPS`, `CONFIG.anthropicRanges`.
- Produces: `class Edge extends Construct` with `alb: elbv2.ApplicationLoadBalancer` and `https: elbv2.ApplicationListener`. `class Firewall extends Construct` takes `{ alb, apps: readonly AppSpec[], anthropicRanges: string[] }`. Writes `PARAM.albDnsName` and `PARAM.albZoneId`.

- [x] **Step 1: Write the failing tests:**
  - **Edge:**
    - `'uses exactly two subnets'`: the load balancer's `Subnets` has length 2.
    - `'redirects HTTP and answers unknown hosts with 404'`: a port 80 listener with a `redirect` to `HTTPS` port 443 (`HTTP_301`), and a port 443 listener whose default action is `fixed-response` with `StatusCode: '404'`.
    - `'speaks TLS 1.2 and up with the wildcard certificate'`: the 443 listener has `SslPolicy: 'ELBSecurityPolicy-TLS13-1-2-2021-06'`, and its certificate resolves `PARAM.certificateArn`.
    - `'holds idle connections 120 seconds, drops bad headers, and logs 14 days'`: attributes `idle_timeout.timeout_seconds` = `120`, `routing.http.drop_invalid_header_fields.enabled` = `true`, `access_logs.s3.enabled` = `true`. The logs bucket blocks public access and expires objects after 14 days.
    - `'is the only way into the server'`: the server's security group has ingress TCP 32768 to 65535 whose source is the load balancer's security group.
  - **Firewall:**
    - `'has three rate rules and no managed rule groups'`: one `AWS::WAFv2::WebACL`, `Scope: 'REGIONAL'`, `DefaultAction` allow, 3 rules, each a `RateBasedStatement` with `EvaluationWindowSec: 300` and `AggregateKeyType: 'IP'`, and no `ManagedRuleGroupStatement` anywhere in the template.
    - `'limits each address to 2,000 requests, Anthropic aside'`: the general rule has `Limit: 2000` and a scope-down `NotStatement` around an `IPSetReferenceStatement`. The IP set holds exactly `CONFIG.anthropicRanges`.
    - `'limits expensive POSTs to 100, Anthropic aside'`: the second rule has `Limit: 100`, and its scope-down is an `AndStatement` of the method `POST` (a `ByteMatchStatement` on `Method`, `EXACTLY`), a `RegexPatternSetReferenceStatement` on `UriPath`, and the same `NotStatement`. The regex set holds every app's `expensivePaths`.
    - `'gives Anthropic its own higher limit'`: the third rule has `Limit: 3000` and a scope-down that is the Anthropic IP set itself.
    - `'protects the load balancer'`: one `AWS::WAFv2::WebACLAssociation` to the load balancer.
    - **Review Focus 4:** `'never counts the audit status check as expensive'`: for each regex in the set, `new RegExp(r).test('/api/audit/status')` combined with the method condition means GET is excluded. Assert the method match is `POST`, and that `^/api/audit/` matches `/api/audit/ghs`.
- [x] **Step 2:** Run them. Expected: FAIL.
- [x] **Step 3:** Implement. WAF metrics on, sampled requests on, and no WAF logging (cost).
- [x] **Step 4:** Run the tests and the synth. Expected: PASS.
- [x] **Step 5: Stop (commit):** `feat: the load balancer and the firewall`.

---

### Task 9: One deploy slot per app

**Files:**
- Create: `lib/constructs/app-slot.ts`, `test/app-slot.test.ts`, `docs/secrets.md`
- Modify: `lib/apps-stack.ts` (one `AppSlot` per entry in `APPS`)

**Interfaces:**
- Consumes: `AppSpec`, `cluster`, `edge.https`, `vpc`, `alerts`, the OIDC provider ARN (built from the account ID, as in Task 3).
- Produces: `class AppSlot extends Construct` with `repository: ecr.Repository` (`portfolio/<slug>`), `logGroup` (`/portfolio/<slug>`), `executionRole` (`<slug>-execution`), `taskRole` (`<slug>-task`), `deployRole` (`<slug>-deploy`), `targetGroup` (`<slug>`), and `noHealthyHostAlarm` (`<slug>-no-healthy-host`).

**Names Phase 3 relies on:** the service is `<slug>` in cluster `portfolio`. The task definition families are `<slug>-web`, `<slug>-setup` (Open Door and Resume IQ), and `<slug>-cleanup`. The SSM prefix is `/portfolio/<slug>/`.

- [x] **Step 1: Write the failing tests** (for `packwright` and `opendoor`, plus a template-wide check):
  - `'keeps the last five images and scans each push'`: repository `portfolio/packwright`, `ImageScanningConfiguration.ScanOnPush: true`, and a lifecycle rule `countNumber: 5`.
  - `'routes only its own host to its own target group'`: a listener rule with priority 20, a `host-header` condition of exactly `packwright.jameslittlefield.net`, forwarding to target group `packwright`. That group is `TargetType: 'instance'`, `Protocol: 'HTTP'`, `HealthCheckPath: '/health/live'`, interval 15, timeout 5, healthy 2, unhealthy 3, and `deregistration_delay.timeout_seconds` = `90` (`120` for `resumeiq`).
  - `'reads only its own secrets'`: the execution role's policy allows `ssm:GetParameters` only on `arn:aws:ssm:us-east-1:<account>:parameter/portfolio/packwright/*`, and the task role has no policy statements.
  - `'pulls only its own image and writes only its own logs'` (the deploy workflow registers task definitions outside CDK, so CDK grants nothing automatically): the execution role allows `ecr:GetAuthorizationToken` on `*`, `ecr:BatchGetImage` and `ecr:GetDownloadUrlForLayer` on the `portfolio/packwright` repository only, and `logs:CreateLogStream` and `logs:PutLogEvents` on the `/portfolio/packwright` log group only. It has no AWS managed policy attached.
  - **Review Focus 5:** `'deploys only from its own repo's production environment'`: the deploy role's trust `sub` is exactly `repo:musicteachj/packwright:environment:production` (`StringEquals`), and `aud` is `sts.amazonaws.com`.
  - **Review Focus 5:** `'touches nothing of another app's'`: in the deploy role's policy, every resource that names an app names `packwright`. ECR push actions are on `portfolio/packwright` only, and `iam:PassRole` is on exactly the two `packwright-*` roles, with the condition `iam:PassedToService` = `ecs-tasks.amazonaws.com`. `ecs:CreateService`, `ecs:UpdateService`, `ecs:DescribeServices` apply to `service/portfolio/packwright` only. `ecs:RunTask` applies to `task-definition/packwright-*`, with the condition `ecs:cluster` equal to the cluster's ARN. `ecs:RegisterTaskDefinition` and `ecs:DescribeTaskDefinition` are on `*`, since the API has no resource-level control (the PassRole limit is what keeps them safe). The policy includes `ecr:GetAuthorizationToken` on `*`, and `ecs:DescribeTasks`, `logs:GetLogEvents` on its own log group. Template-wide: no deploy role's policy mentions another slug.
  - `'alarms when it has no healthy host, but only emails once live'`: an alarm named `packwright-no-healthy-host` on `HealthyHostCount` (dimensions: this target group and the load balancer), `LessThanThreshold` 1, `TreatMissingData: 'breaching'`, and no `AlarmActions` while `live: false`. A second test with `live: true` has the alerts topic as its action.
  - `'keeps logs 14 days'`: log group `/portfolio/packwright` with `RetentionInDays: 14`.
- [x] **Step 2:** Run them. Expected: FAIL.
- [x] **Step 3:** Implement. The target group has no targets until Phase 3's service registers them.
- [x] **Step 4:** Write `docs/secrets.md`: one table per app with every SecureString name the app reads, copied from its deploy notes, under `/portfolio/<slug>/`. Note that Open Door's notes proposed `/portfolio/open-door/`. The slug is `opendoor`, and Phase 3 updates Open Door's `DEPLOY.md` to match. Plain values stay in each app's task definition, not here. The PostgreSQL address for the apps is `172.17.0.1:5432`. `FORWARDED_ALLOW_IPS` is the VPC CIDR, `10.20.0.0/16`.
- [x] **Step 5:** Run the tests and the synth. Expected: PASS.
- [x] **Step 6: Stop (commit):** `feat: a deploy slot for each app`.

---

### Task 10: The fallback site and the failover pairs

**Files:**
- Create: `lib/constructs/fallback-site.ts`, `lib/constructs/failover-record.ts`, `fallback/function.js`, `fallback/site/opendoor.html`, `packwright.html`, `resumeiq.html`, `folio.html`, `test/fallback-site.test.ts`, `test/failover-record.test.ts`, `test/fallback-function.test.ts`
- Modify: `lib/long-lived-stack.ts`

**Interfaces:**
- Produces: `class FallbackSite extends Construct` with `distribution: cloudfront.Distribution`, which writes `PARAM.fallbackDomain`. `class FailoverRecord extends Construct` takes `{ zone, app: AppSpec, albDnsName: string, albZoneId: string, fallback: cloudfront.IDistribution }`. `LongLivedStack` creates one `FailoverRecord` per app with `live: true`, which is none in Phase 2.

`fallback/function.js` (CloudFront Functions runtime 2.0): a request whose path starts with `/assets/` passes through. Any other request gets its URI set to `/<slug>.html`, where the slug is the Host header's first label if it's one of the four. An unknown host gets `/index.html`, a plain page linking the portfolio. Each page is plain HTML with inline CSS. It says the app is "back shortly" and links the portfolio and the other three apps. The video and case-study links are added in Phase 3.

- [x] **Step 1: Write the failing tests:**
  - **Function:** `'serves each app its own page for every path'`: load `fallback/function.js` in a `vm` context and call `handler` with an event for host `opendoor.jameslittlefield.net` and URI `/api/v1/anything`. The result's URI is `/opendoor.html`. `/assets/x.mp4` stays `/assets/x.mp4`. Host `evil.example` gives `/index.html`.
  - **Site:**
    - `'serves the four hosts from a private bucket'`: a distribution with `Aliases` equal to the four hosts, the wildcard certificate, an origin access control, and a bucket with Block Public Access on and no website hosting.
    - `'runs the host function on every viewer request'`: a function association `viewer-request`.
    - `'adds the managed security headers'`: response headers policy ID `67f7725c-6f97-4210-82d7-5512b31e9d03` (the managed `SecurityHeadersPolicy`).
    - `'publishes its domain'`: the `PARAM.fallbackDomain` parameter.
  - **Failover (Review Focus 3):**
    - `'pairs a primary on the load balancer with a secondary on CloudFront'`: two `AWS::Route53::RecordSet` of type `A` for `packwright.jameslittlefield.net`. One has `Failover: 'PRIMARY'`, an alias to the load balancer, and `EvaluateTargetHealth: false`. The other has `Failover: 'SECONDARY'` and an alias to the distribution.
    - `'fails over on that app's own alarm only'`: one `AWS::Route53::HealthCheck` with `Type: 'CLOUDWATCH_METRIC'`, `AlarmIdentifier.Name: 'packwright-no-healthy-host'`, region `us-east-1`, and `InsufficientDataHealthStatus: 'Unhealthy'`, referenced by the primary record.
    - `'creates no pair while no app is live'`: the `LongLivedStack` template has 0 `AWS::Route53::RecordSet`.
- [x] **Step 2:** Run them. Expected: FAIL.
- [x] **Step 3:** Implement. Deploy `fallback/site` with `BucketDeployment`. The bucket and distribution are `RETAIN`.
- [x] **Step 4:** Run the tests and the synth. Expected: PASS.
- [x] **Step 5: Stop (commit):** `feat: the fallback site and failover pairs`.

---

### Task 11: Scheduled-job failure alerts

**Files:**
- Modify: `lib/apps-stack.ts`, `test/apps-stack.test.ts`

**Interfaces:**
- Produces: a Scheduler schedule group `portfolio-jobs`. Phase 3 puts every app's hourly job in it and starts each task with `group: 'scheduled'`.

- [x] **Step 1: Write the failing tests:**
  - `'tells James when a scheduled job exits non-zero'`: an `AWS::Events::Rule` matching `source: ['aws.ecs']`, `detail-type: ['ECS Task State Change']`, `detail.group: ['scheduled']`, `detail.lastStatus: ['STOPPED']`, `detail.containers.exitCode: [{ 'anything-but': 0 }]`, targeting the alerts topic.
  - `'and when one fails to start'`: a second rule with `detail.stopCode: ['TaskFailedToStart']` and the same group.
  - `'and when the scheduler cannot launch it'`: a schedule group named `portfolio-jobs`, and an alarm on `AWS/Scheduler` `TargetErrorCount` for that group above 0.
  - `'alarms on load balancer 5xx'`: an alarm on `HTTPCode_ELB_5XX_Count`, sum of at least 10 over 5 minutes, 2 periods, to the topic.
  - The topic's policy lets `events.amazonaws.com` publish.
- [x] **Step 2:** Run them. Expected: FAIL.
- [x] **Step 3:** Implement.
- [x] **Step 4:** Run everything: `npm test`, `npm run typecheck`, `ALERT_EMAIL=test@example.com npm run synth`. Expected: PASS.
- [x] **Step 5: Stop (commit):** `feat: alerts for failed scheduled jobs and load balancer errors`.
- [x] **Step 6: PR checkpoint.** If the repo is on GitHub (Task 1 Step 7), stop for James's OK to push the branch and open a PR into `main`, and suggest a review before merging.

---

### Task 12: Apply the stacks

Every step here changes AWS. For each stack: run `npx cdk diff <Stack> --profile portfolio`, show James the summary (resources added, changed, removed, and anything marked replace), and **stop for his OK**. Then Claude runs `npx cdk deploy <Stack> --profile portfolio --require-approval never`, with `ALERT_EMAIL` set in that command's environment from James's message (never written to a file or the repo). If the SSO session has expired, ask James to run `aws sso login --profile portfolio`.

- [x] **Step 1: `PortfolioBaseline`.** Afterwards, James confirms the SNS subscription email.
- [x] **Step 2: `PortfolioLongLived`.** Afterwards, the certificate shows `ISSUED`, and `aws ec2 describe-volumes` shows the data volume `available` in `CONFIG.primaryAz`.
- [x] **Step 3: `PortfolioApps`.** **Before the deploy, check the diff shows no `Replace` on anything stateful.** Afterwards:
  - `aws ecs list-container-instances --cluster portfolio` shows 1 instance.
  - The `postgres` service is steady with 1 running task.

  **Result (2026-11-22):** the diff was 89 additions and no replacements. The first deploy (`--no-rollback`) failed on the `postgres` service: ECS's deployment circuit breaker tripped about 90 s after "no container instances", while the server was still running its 3-minute boot script, and the server registered a minute later. The retry deploy completed in 176 s: 1 container instance, `postgres` 1 of 1 running and healthy. A lasting fix (no circuit breaker on the `postgres` service) follows as its own change.
- [x] **Step 4: The foundation's own checks.** Record each result in this plan.

  **Results (2026-11-22), all passing:** HTTP gives 301; an unknown host over HTTPS gives 404 (TLS 1.1 is refused); the Elastic IP answers on none of 22, 80, 443, 5432, 32768. On the server (through Systems Manager Run Command): `/data` is xfs with label `pfolio-data`; swap is 2G; `postgres` is 999:999 mode 700 and `folio` is 10001; the metadata address is blocked from a bridge container and from the host-network PostgreSQL container (uid 999 on the host is `systemd-oom`, which never needs it); `select 1` returns 1 with the password kept inside the container; `ECS_DISABLE_PRIVILEGED=true` and `data-mounted=true` are set. `CWAgent` memory and disk metrics (`/` and `/data`) arrive. Every server alarm is `OK` except `cpu-credits-low` (expected at first boot, standard credits); the four no-healthy-host alarms sit in ALARM with no actions, as designed. The fallback was checked after Step 2: each app host gets its own page for any path, with the security headers.
  - **From outside:**
    - `curl -sI http://<alb dns>/` gives a 301 to HTTPS.
    - `curl -s -o /dev/null -w '%{http_code}' --resolve nothing.jameslittlefield.net:443:<alb ip> https://nothing.jameslittlefield.net/` gives 404.
    - The Elastic IP answers nothing: `nc -z -w 5 <eip> 22`, `80`, `443`, `5432`, and `32768` all fail.
  - **Through Session Manager** (`aws ssm start-session --target <instance id> --profile portfolio`):
    - `findmnt /data` shows xfs.
    - `swapon --show` shows 2G.
    - `ls -ln /data` shows `postgres` owned by 999 and `folio` by 10001.
    - `docker run --rm public.ecr.aws/docker/library/busybox wget -T 3 -qO- http://169.254.169.254/` fails.
    - `docker exec` into the postgres container and run `psql -h 172.17.0.1 -U postgres -c 'select 1'` with the password from SSM, typed into the session, never echoed.
  - **CloudWatch:** the `CWAgent` metrics `mem_used_percent` and `disk_used_percent` (`/data`) are arriving. Every server alarm is `OK`.
  - **Fallback:** `curl -s --resolve opendoor.jameslittlefield.net:443:<a CloudFront IP> https://opendoor.jameslittlefield.net/x` returns the Open Door "back shortly" page.
- [x] **Step 5: Reboot drill.** With James's OK, run `aws ec2 reboot-instances`. Afterwards:
  - `/data` is mounted with its data intact (a marker file written before the reboot is still there).
  - The postgres service is running again.
  - The IMDS block still holds.

  **Result (2026-11-22), passing:** the server was back in about a minute. The marker written before the reboot was intact, `/data` remounted by label, swap came back, the per-boot `portfolio-data-mounted-attribute` unit ran successfully, `ecs.config` holds exactly one `data-mounted=true` line and the ECS API shows `true`, PostgreSQL restarted as a new healthy task and answers `select 1`, and the metadata address is still blocked from both kinds of container. The marker was removed afterwards.

---

### Task 13: The portfolio site deploys without a stored key

**Files (in `my-portfolio`, on a branch from its deploy branch):**
- Modify: `.github/workflows/deploy-aws.yml`

- [x] **Step 1:** Change the deploy job:
  - `permissions: { contents: read, id-token: write }` on the deploy job only, with `contents: read` at the top level.
  - `environment: production`.
  - `aws-actions/configure-aws-credentials` with `role-to-assume: arn:aws:iam::<account>:role/portfolio-site-deploy` and no access key inputs.
  - Pin every action to a commit SHA, with its version as a comment, each checked against its tag through the action's own repository.

  Also carry the same change into `nuxt-rewrite` if that branch has its own copy of the workflow, and say which.
- [x] **Step 2: Stop (GitHub settings, with James's OK):**
  - Create the repo's `production` environment, limited to the `main` branch.
  - Turn on secret scanning, push protection, and Dependabot alerts if they're off.
- [x] **Step 3: Stop (commit, push, PR, each with James's OK).** After James merges, watch the deploy run. The S3 sync and the CloudFront invalidation must pass under the role.
- [x] **Step 4: Retire the key** (AWS and GitHub changes, so they need OK):
  - Deactivate the `github-actions-deploy` access key. Wait for one more green deploy, then delete the key and the user.
  - Delete the repo secrets `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`.

  **Result (2026-11-23):** the first deploy under the role (2026-11-23 01:43 UTC) and a second one with the key deactivated (run 45169389842) both passed. The key, the `github-actions-deploy` user (after detaching `AmazonS3FullAccess` and `CloudFrontFullAccess`), and the secrets `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, and `CLOUDFRONT_DISTRIBUTION_ID` are deleted. The account has no IAM users left. The confirming run needed two re-runs for unrelated flaky e2e tests in `my-portfolio` (`section-nav` keyboard focus, `contact` "outside of the viewport").

---

### Task 14: Outside AWS, and the runbooks

**Files:**
- Create: `docs/runbooks/incident.md`, `docs/runbooks/restore.md`, `docs/runbooks/patching.md`
- Modify: `PLAN.md` (Phase 2 row, the Phase 0 items this phase closed)

- [ ] **Step 1 (James): Console steps,** each confirmed back to the chat. No values in chat.
  - **Anthropic:**
    - Workspaces `Open Door` ($22 limit, alerts $10 and $18), `Packwright`, `Resume IQ`, and `Folio` ($12 each, alerts $5 and $9), plus a `dev` workspace with its own limit.
    - An API key per workspace, typed into `/portfolio/<slug>/ANTHROPIC_API_KEY`.
    - The organization spend limit.
    - Each workspace's default inference region is **global** (the PLAN.md note).

    **Anthropic result (2026-11-23, James):** the four existing app workspaces are the production workspaces: `open-door` ($22, alerts $10 and $18), `packwright`, `smart-resume-builder` (Resume IQ), and `brand-content-studio` (Folio) ($12 each, alerts $5 and $9). A new `dev` workspace ($10) carries local development and paid runs. All five default to **Global routing**. Auto-reload is off. The organization limit is **$200 for November** (about $62 was already spent on development this month), with a notification at $180; lower it to **$70** (notifications about $50 and $65) on 2026-12-01. API keys are created per app at its Phase 3 go-live, not now. Before then, James moves local development to a `dev` key and disables the old key in each app workspace.
  - **Cloudflare:** one Turnstile site for the four hostnames. Its site key and secret go into each app's parameters, named as in `docs/secrets.md`.
  - **MongoDB Atlas:**
    - Remove old database users and network entries.
    - Add users `packwright` and `folio`, each limited to its own database.
    - Network access: only the server's Elastic IP, plus James's IP if he wants it.
    - TLS stays on.
    - The connection strings (naming their databases) go into SSM.
  - **OpenAI:** a hard limit on Folio's project, with auto-recharge off.
- [x] **Step 2:** Write the runbooks from design 5.7 and 5.10 item 10:
  - **`incident.md`:**
    - **AI spend spike:** set the SSM String `/portfolio/<slug>/AI_MONTHLY_BUDGET_USD` to `0` and force a new deployment. Disabling that app's Anthropic API key is the instant backstop (archiving a workspace is not reversible).
    - **Leaked secret:** rotate it in SSM and restart. For an AWS key, deactivate it and check CloudTrail.
    - **App compromised:** scale its service to 0. Failover takes about 3 minutes.
    - **AWS bill spike:** go from the anomaly email to Cost Explorer. Stop the instance if needed.
  - **`restore.md`:** rebuild with `cdk deploy PortfolioApps`. If the volume is lost, create one from the newest DLM snapshot in `CONFIG.primaryAz`, put its ID in `/portfolio/infra/data-volume-id`, and deploy again. Then re-run each app's setup task.
  - **`patching.md`:** monthly, overnight US Eastern. On the instance, `sudo dnf upgrade --releasever=latest -y` and a reboot (about 3 minutes, mostly covered by the fallback). The same night, rebuild and redeploy each app image. Pin the new AMI in `lib/config.ts` only through a planned instance replacement, never as a side effect.
- [ ] **Step 3:** Update `PLAN.md`:
  - Phase 2 row: done, with the date.
  - Phase 0: tick the portfolio key's replacement.
  - Phase 3's notes: the slug names, the `group: 'scheduled'` convention, and that services and task definitions are created by each app's deploy workflow.
- [ ] **Step 4: Stop (commit):** `docs: runbooks and the Phase 2 status`.

---

## Calls made in this plan (for James to check)

1. **Each app's deploy workflow owns its service and task definitions; CDK owns everything around them.** The design lists services under the CDK app part. With CDK owning both, every image deploy would either need CloudFormation rights in each app's deploy role or drift from the template. So CDK builds the slot (ECR, roles, target group, listener rule, alarm), and the workflow creates or updates the service. PostgreSQL is the exception: it has no repo, so CDK owns it.
2. **App slugs match the subdomains:** `opendoor`, `packwright`, `resumeiq`, `folio`. Open Door's notes proposed `/portfolio/open-door/`; Phase 3 updates them.
3. **Three stacks** (the account baseline split from the long-lived part), joined by SSM parameters, not exports, so teardown is never blocked.
4. **IAM Identity Center** for James's admin sign-in, so his machine holds no long-lived AWS keys. Claude's commands run through that short-lived sign-in.
5. **Task roles have no permissions.** No app calls AWS at runtime. The execution roles read each app's own secrets, which meets the design's "read only `/portfolio/<app>/*`".
6. **PostgreSQL uses host networking with `listen_addresses=172.17.0.1`.** ECS port mappings can't bind a single host address, and this way the port is never on a public interface. The security group would block it anyway.
7. **Anthropic's WAF limit is 3,000 per address per 5 minutes.** The design said "higher"; Packwright's own shared limit is 1,000 an hour.
8. **Availability zones** `us-east-1a` (server and volume) and `us-east-1b` (the ALB's second subnet), confirmed in Task 2.
9. **The VPC is `10.20.0.0/16`.** That's the value for `FORWARDED_ALLOW_IPS` and Folio's setting.
10. **GuardDuty's trial starts at go-live** (Phase 3), as the design says.
