# Phase 3: Deploy and Go-Live Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Put each app live on its subdomain, in order (Packwright, Open Door, Resume IQ, Folio), each one deployed from its `main` branch by its own workflow and passing every go-live check before its portfolio link turns on.

**Architecture:** Phase 2 built the foundation and one deploy slot per app (ECR `portfolio/<slug>`, roles `<slug>-execution`, `<slug>-task`, and `<slug>-deploy`, target group `<slug>`, alarm `<slug>-no-healthy-host`).
- **Each app repo** gains `deploy/ecs/*.json` (its task definitions and service) and a deploy job at the end of its CI workflow. On a push to `main`, after CI passes, the job builds the image, registers the task definitions, runs the setup task if there is one, creates or updates the service, and smoke-tests it.
- **`portfolio-infra`** gains the hourly job schedules and, per app, `live: true`. That turns on the app's alarm emails and its DNS failover pair.
- **Every app first goes out with its AI budget at $0,** so nothing can spend money until its checks pass.

**Tech Stack:** GitHub Actions (OIDC to AWS), AWS CLI v2, `jq`, AWS CDK (`portfolio-infra`), each app's own stack.

**Spec:** `docs/design/2026-11-18-portfolio-apps-aws-deployment-design.md` (5.5 Deploys and Scheduled jobs, 5.9 steps 2 to 5 and the go-live checks, 5.10 security go-live checks). Also `PLAN.md` ("Notes from the Phase 1 PR reviews"), `docs/plans/2026-11-22-phase-2-aws-foundation.md` (the names this phase plugs into), `docs/secrets.md`, and each app's deploy notes: `packwright/docs/plans/2026-11-19-portfolio-demo-readiness.md` ("Deferred to Phase 2/3"), `open-door/docs/DEPLOY.md`, `smart-resume-builder/docs/DEPLOYMENT.md`, `brand-content-studio/docs/DEPLOY.md`.

**Starts when:** Phase 2's Task 12 checks have passed.

## Global Constraints

- **Approval stops.**
  - Every commit, push, PR, merge into `main`, and AWS or GitHub change needs James's explicit OK, one action at a time.
  - Claude runs the commands itself after that OK (James, 2026-11-22).
  - James does only browser sign-ins, typing secret values, and third-party consoles.
- **Each app repo's own `CLAUDE.md` rules apply** inside that repo: its review ladder, its changelog, its branch flow (feature branch into `dev`, then the release into `main`).
- **No paid AI runs by Claude.** The go-live AI check is one action James takes himself in a browser, after he says so.
- **No secret values** in chat, repos, task definitions, or logs. Secrets come from SSM through each container's `secrets`.
- **Writing:** American English, and no em dashes.
- **Names from Phase 2:**
  - cluster `portfolio`
  - service `<slug>`
  - families `<slug>-web`, `<slug>-setup`, `<slug>-cleanup`
  - SSM prefix `/portfolio/<slug>/`
  - log group `/portfolio/<slug>`
  - Scheduler group `portfolio-jobs`, and tasks started by a schedule carry `group: scheduled`
- **Slugs:** `packwright`, `opendoor`, `resumeiq`, `folio`. The hosts are `<slug>.jameslittlefield.net`.
- **Every container:**
  - Runs as the image's non-root user, with `readonlyRootFilesystem: true` and a `/tmp` tmpfs.
  - Drops all capabilities, sets `dockerSecurityOptions: ["no-new-privileges"]`, and is never privileged.
  - Logs to `awslogs` in `/portfolio/<slug>`.
  - Has a memory reservation and hard limit from design 5.5.
- **The budget lives in SSM, not in the task definition.** `AI_MONTHLY_BUDGET_USD` is a String parameter `/portfolio/<slug>/AI_MONTHLY_BUDGET_USD`, injected through `secrets`. The off switch is then: set it to `0` and force a new deployment, with no commit.
- **Deploy order:** Packwright, Open Door, Resume IQ, Folio (design 5.9). The résumé goes out only after Open Door, Packwright, and the portfolio rewrite are live and checked.

## Review Focus

1. **A deploy that leaves the old version serving after a failed setup or migration.** Expected: the workflow stops before touching the service when the setup task exits non-zero, and prints the task's log. Tested in Task 2 Step 1 (`deploy.sh` with a failing setup).
2. **Two Folio or PostgreSQL copies on one data folder during a deploy.** Expected: Folio's service is minimum 0%, maximum 100%. Tested in Task 8.
3. **A visitor's real IP lost behind the load balancer, so one office shares a limit with everyone.** Expected: each app's proxy-trust setting is exactly the one in its notes, and the second-network check in the go-live list proves it. Tested in each app's go-live task.
4. **A secret printed by the workflow.** Expected: the workflow never echoes task definitions with resolved values (it has none to echo: `secrets` holds ARNs only) and never runs with `set -x`. Tested in Task 2 Step 1 (a test asserts `deploy.sh` has no `set -x` and every task definition has no `environment` entry whose name matches `KEY|SECRET|PASSWORD|TOKEN|URI|URL`, except `APP_ORIGIN`, `CLIENT_URL`, and `CORS_ORIGINS`).
5. **A scheduled job failing silently.** Expected: each schedule starts its task with `group: scheduled`, so Phase 2's failure rules email James. Tested in Task 1.

---

## The deploy contract (every app repo)

**Files in the app repo:**
- `deploy/ecs/web.json`: the `<slug>-web` task definition, with the placeholders `__IMAGE__`, `__ACCOUNT_ID__`, and `__REGION__`.
- `deploy/ecs/setup.json` (Open Door, Resume IQ) and `deploy/ecs/cleanup.json` (Open Door, Resume IQ, Folio).
- `deploy/ecs/service.json`: the `create-service` input, with the placeholder `__TARGET_GROUP_ARN__`.
- `deploy/deploy.sh`: run by the workflow and testable on its own.
- `deploy/smoke.sh`.

**`deploy/deploy.sh <image>`**, under `set -euo pipefail` (never `set -x`):
1. Renders each `deploy/ecs/*.json` with `jq` (no `envsubst`, so nothing else expands).
2. Registers every task definition, and keeps the new `web` revision ARN. It also keeps the new revision number of each scheduled job (`cleanup.json`) for step 7. The schedule reads its parameter at the next `PortfolioApps` deploy (Task 1), never on its own.
3. If `setup.json` exists: runs it with `aws ecs run-task --cluster portfolio --launch-type EC2`, then `aws ecs wait tasks-stopped`. If any container's `exitCode` isn't `0`, it prints the last 50 log lines and exits 1 **before the service is touched**.
4. If `describe-services` finds `<slug>` `ACTIVE`: runs `update-service --task-definition <web arn>`. Otherwise it creates the service from `service.json`.
5. Runs `aws ecs wait services-stable --cluster portfolio --services <slug>`.
6. Runs `deploy/smoke.sh`.
7. Only after `smoke.sh` passes, writes each job's revision number to the String parameter `/portfolio/<slug>/<job>-revision` (`aws ssm put-parameter --overwrite`), so a failed release never leaves its revision for the next infra deploy to schedule.

**Learned from Packwright's reviews and first deploys (2026-11-23 and 24): the shared script's base behavior comes from Packwright, but the final design, which both live apps now run, is Open Door's copy (see the next block).** On top of steps 1 to 7 above, the shared script:
- describes the service first and refuses a `DRAINING` service or one scaled to 0 on purpose **before any setup task runs**, so a refused deploy never migrates the database ahead of the code;
- when the setup waiter gives up, exits 1 naming the setup task's ARN and saying not to re-run until it has stopped (the deploy roles have no `ecs:StopTask`, which cannot be scoped to one app's tasks on the shared cluster);
- on update, also passes `service.json`'s `deploymentConfiguration`, `healthCheckGracePeriodSeconds` and `loadBalancers` (all three required in `service.json`), and **never** `desiredCount`, so a deliberate scale to 0 survives a deploy;
- waits up to 30 minutes for the service to settle, then checks the primary deployment is the new revision (a circuit-breaker rollback must not pass as a success);
- gives `aws` calls inside `while read` loops `</dev/null`.

The CI job sets `timeout-minutes: 58`: worst case 8 (the build-and-push step, which has its own `timeout-minutes: 8`; measured 16 to 29 seconds) + 10 (setup wait) + 30 (settle) + 5 (smoke) + 1 = 54, inside the 1 hour OIDC session, which is taken about a minute in. It builds with `--provenance=false --sbom=false`: without them buildx pushes an image index with untagged attestation manifests, ECR's basic scan on push scans nothing, and the keep-5 lifecycle rule counts three entries per deploy. Each app supplies its own `smoke.sh`. Each repo's GitHub OIDC setting must use the immutable subject, which the deploy roles trust (PR #9).

**Learned from Open Door's reviews (2026-11-24; Packwright PR #130 deployed it the same day, Open Door's follow-up is PR #134): Tasks 6 and 8 copy `open-door/deploy/deploy.sh`, `head-of-main.sh`, `smoke.sh` and its CI `deploy` job.** This is the final design both live apps run. On top of the list above:
- **Two head-of-main checks through one shared script, `deploy/head-of-main.sh` (identical in every repo):** one before the AWS credentials, one right before the single `buildx --push` step, so a refused run pushes nothing. Each refuses a run whose `github.sha` is not the head of `main` (a re-run or a late approval of an older run would otherwise deploy old code).
- **Setup rule:** after the waiter gives up, a task is judged only if it is STOPPED, or if every container has an exit code and a stop code is present. A setup counts as successful only with exit code 0 and stop code `EssentialContainerExited`. A manual stop (`UserInitiated`) or any other stop code fails before the service is touched; a missing stop code gets its own message.
- **Smoke waits by time, not tries:** `SMOKE_FIRST_SECONDS` 180 for the first check (on a first service creation `services-stable` can return before the target is healthy), `SMOKE_SECONDS` 30 for each later one, and `SMOKE_DELAY_SECONDS` 5 with a minimum of 1. Numeric settings are validated, and the run stops at the first failed check.

**After each app release,** run the revision check (Task 1, Interfaces) and a `PortfolioApps` deploy, so a schedule never points at an image that has aged out of ECR (each repository keeps 5 images). If the schedules are paused, check their state after the deploy (`patching.md`, "Pause and resume the scheduled jobs"). Never approve an Open Door deploy and a Resume IQ deploy at the same time: together they could use about 96 of the shared PostgreSQL server's 97 app connections (design, "PostgreSQL 17 with pgvector", connection budget).

**`deploy/smoke.sh`:** every request uses `curl --connect-to <host>:443:${ALB_DNS_NAME}:443 https://<host>/...`. That works before and after the DNS record exists. Each app's three checks come from its notes. Any failure exits 1.

**The workflow:** a `deploy` job added at the end of the repo's existing CI workflow.
- **Trigger:** the workflow gains `on: workflow_dispatch`, and the job has `if: ${{ !cancelled() && (github.event_name == 'push' || github.event_name == 'workflow_dispatch') && github.ref == 'refs/heads/main' && !contains(needs.*.result, 'failure') && !contains(needs.*.result, 'cancelled') }}`. Its `needs` are every job in that workflow. The `!cancelled()` matters wherever a needed job can be skipped (a path filter): without a status function GitHub adds `success()`, and a skipped need then skips the deploy silently (found in Open Door's review, 2026-11-24). If the workflow has its own `concurrency` with `cancel-in-progress: true`, limit that to pull requests, or a run by hand on `main` cancels a running deploy, possibly mid-setup.
- **A run by hand on `main`** (`workflow_dispatch`) redeploys the current commit with no new one. The runbooks use it for the monthly image rebuild (`docs/runbooks/patching.md`) and to re-create the services after a rebuild (`docs/runbooks/restore.md`). It still waits for the `production` approval. (Re-running an old run is not a substitute: GitHub allows re-runs only within 30 days.)
- **Environment and permissions:** `environment: production`, `permissions: { contents: read, id-token: write }` on this job only, and `concurrency: { group: deploy-production, cancel-in-progress: false }`.
- **Steps:** every action pinned to a commit SHA, with its version as a comment:
  1. `actions/checkout`
  2. `aws-actions/configure-aws-credentials` with `role-to-assume: arn:aws:iam::${{ vars.AWS_ACCOUNT_ID }}:role/<slug>-deploy`, region `us-east-1`
  3. `aws-actions/amazon-ecr-login`
  4. `docker buildx build --platform linux/amd64 --push -t <registry>/portfolio/<slug>:${{ github.sha }}-${{ github.run_id }}-${{ github.run_attempt }} .` (a unique tag per run and attempt: the ECR repositories are mutable, so a rebuild by hand or a re-run must never overwrite the image an older revision names; changed 2026-11-23 in Packwright's review). The deploy job also sets `timeout-minutes: 58` (the OIDC session lasts 1 hour; the budget is in the "Learned from Packwright" block above), and this step runs only after the second head-of-main check (see "Learned from Open Door").
  5. `deploy/deploy.sh <that image>` with `ALB_DNS_NAME: ${{ vars.ALB_DNS_NAME }}` and `TARGET_GROUP_ARN: ${{ vars.TARGET_GROUP_ARN }}`

**Repo settings** (Claude, with OK):
- Variables `AWS_ACCOUNT_ID`, `ALB_DNS_NAME`, and `TARGET_GROUP_ARN` (from `aws elbv2 describe-target-groups --names <slug>`).
- A `production` environment: **required reviewer James**, `prevent_self_review` false (James merges and approves his own deploys), and deployment branches `main` only. **Create it before the first merge to `main`:** GitHub creates an unprotected `production` the first time a job names it (Phase 2 Task 13). For example `gh api -X PUT repos/<owner>/<repo>/environments/production --input -` with `{"reviewers":[{"type":"User","id":<James's user ID>}],"prevent_self_review":false,"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}`, then `gh api -X POST repos/<owner>/<repo>/environments/production/deployment-branch-policies -f name=main -f type=branch`. Read it back (`gh api repos/<owner>/<repo>/environments/production`) before the merge.

**`deploy/ecs/service.json`:**
- `cluster: portfolio`, `serviceName: <slug>`, `launchType: EC2`, `desiredCount: 1`.
- `healthCheckGracePeriodSeconds: 60`.
- `loadBalancers: [{ targetGroupArn, containerName: <slug>, containerPort }]`.
- `deploymentConfiguration`:
  - `deploymentCircuitBreaker: { enable: true, rollback: true }`
  - minimum and maximum percent `100` and `200`, or `0` and `100` for Folio
- `placementConstraints: []` on the service. Folio's constraint is on its task definitions (Task 8).

## The go-live checklist (every app; record each result in its task)

1. **Smoke tests pass** on the final deploy.
2. **Budget 0 shows the free path:** with the SSM budget at `0`, the landing page offers the free path, and a live action is refused with the friendly message.
3. **A second network:** from James's phone on cellular (not Wi-Fi), the demo starts. The app's own log line or rate-limit header shows the phone's public IP, not `10.20.x.x`.
4. **IP spoofing:** sending a forged leftmost `X-Forwarded-For` twice doesn't change the rate-limit key.
5. **Closed routes:** each app's closed routes return 404 (for example `POST /api/auth/login`), and API docs are off.
6. **Cross-visitor:** a second browser profile can't read or change the first visitor's work. Use a link copied from the first profile.
7. **Headers:** CSP (with `challenges.cloudflare.com`), HSTS, `nosniff`, and frame protection are all present.
8. **Image:** the ECR scan of the deployed tag shows no critical findings.
9. **A dummy Turnstile token is refused:** a request with `XXXX.DUMMY.TOKEN.XXXX` gets the app's bot-check refusal (PLAN.md note).
10. **Memory:** in a Session Manager shell, `docker stats --no-stream` shows the containers under their limits. Record the figures.
11. **The real bot check:** in a browser, the Turnstile widget draws and the demo starts.
12. **Failover drill (after `live: true`):**
    - Run `aws ecs update-service --desired-count 0`. Within about 3 minutes, only this subdomain shows the fallback page, and every other live app is unaffected.
    - Run `--desired-count 1`. The subdomain comes back.
13. **One live AI action, by James himself (with his OK):** after the budget is set to its real value, he tries one action in a browser. Claude watches the log for a settled reservation.

---

### Task 1: Scheduled jobs, live switches, and the budget off switch (`portfolio-infra`)

**Files:**
- Create: `lib/constructs/job-schedule.ts`, `test/job-schedule.test.ts`
- Modify: `lib/apps.ts` (add `jobs: { name: 'cleanup'; memoryNote: string }[]` per app: `opendoor`, `resumeiq`, and `folio` each have one `cleanup`; `packwright` has none), `lib/apps-stack.ts`, `lib/constructs/app-slot.ts` (each deploy role of an app with a job may write that app's exact `/portfolio/<slug>/<job>-revision` parameters; Packwright's gets none), `docs/runbooks/incident.md`

**Interfaces:**
- Produces: `class JobSchedule extends Construct` with props `{ app: AppSpec; job: string; cluster: ecs.ICluster; executionRole: iam.IRole; taskRole: iam.IRole; group: scheduler.CfnScheduleGroup }`. It schedules `rate(1 hour)`, runs task definition `arn:aws:ecs:us-east-1:<account>:task-definition/<slug>-<job>:<revision>`, `LaunchType: EC2`, `Group: 'scheduled'`, `State: 'ENABLED'`. **The revision is pinned, never the bare family** (design section 8, 2026-11-22): it comes from the String parameter `/portfolio/<slug>/<job>-revision` (`ssm.StringParameter.valueForStringParameter`), which `deploy.sh` writes. CloudFormation resolves it at each `PortfolioApps` deploy, so a revision registered later (even by a compromised deploy role, since `RegisterTaskDefinition` is `*`) runs only after James's next infra deploy. A role for the schedule may run only that family and pass only that app's two roles.
- **A schedule exists only for apps with `live: true`.** The parameter exists by then (the app's first deploy wrote it), and a missing parameter would fail the whole `PortfolioApps` deploy.
- `AppSlot`'s deploy role gains `ssm:PutParameter` on exactly `arn:aws:ssm:<region>:<account>:parameter/portfolio/<slug>/<job>-revision` for each of the app's jobs, and nothing else in SSM. An app with no jobs (Packwright) gets no such statement. The schedule role's trust requires `aws:SourceAccount` and `aws:SourceArn` = the schedule group ARN (`schedule-group/portfolio-jobs`), because Scheduler sends the group's ARN, never the schedule's.
- **Revision check, before every `PortfolioApps` deploy** (not only ones you expect to move a revision: each deploy picks up whatever is in `/portfolio/<slug>/*-revision` at that moment, and a moved revision makes CloudFormation update that schedule and write `State: ENABLED`, undoing a paused schedule): read `/portfolio/<slug>/<job>-revision` and run `aws ecs describe-task-definition --task-definition <slug>-<job>:<revision> --query 'taskDefinition.[registeredAt,volumes,containerDefinitions[].[image,user,privileged,mountPoints]]'`. Compare it with `deploy/ecs/<job>.json` at the `main` commit James approved: the image tag is that commit's, the volumes and mount points are the same (Folio's `/data/folio/storage` only), no container is privileged, the user is the same, and `registeredAt` is from that commit's deploy run. A compromised deploy role could register the approved image with a host-path volume, so the image alone proves nothing. `cdk diff` does not show a changed parameter value.

- [x] **Step 1: Write the failing tests:**
  - `'runs each live app's cleanup hourly on the cluster'`: with `opendoor` live, an `AWS::Scheduler::Schedule` in group `portfolio-jobs`, `ScheduleExpression: 'rate(1 hour)'`, target ECS parameters with `TaskDefinitionArn` built from `task-definition/opendoor-cleanup:` and the `/portfolio/opendoor/cleanup-revision` parameter, `LaunchType: 'EC2'`, `Group: 'scheduled'`.
  - `'never runs the bare family'`: no `TaskDefinitionArn` ends in `task-definition/<slug>-cleanup` without a revision.
  - `'has no schedule until the app is live'`: no schedule names an app with `live: false`.
  - `'lets each deploy role write only its own revision parameters'`: `ssm:PutParameter` on exactly `parameter/portfolio/opendoor/cleanup-revision`, and nothing else in SSM; Packwright's deploy role has no SSM statement.
  - `'may run only its own job'`: the schedule role allows `ecs:RunTask` on `task-definition/opendoor-cleanup:*` with `ecs:cluster` equal to the cluster ARN, and `iam:PassRole` (only to `ecs-tasks.amazonaws.com`) on exactly `opendoor-execution` and `opendoor-task`; its trust names the scheduler, the account, and the schedule group ARN.
  - `'Packwright has no scheduled job'`: no schedule names `packwright`.
- [x] **Step 2:** Run it. Expected: FAIL.
- [x] **Step 3:** Implement. After the first app's cleanup goes live (Task 5 Step 6), confirm in the schedule's first run that the task's `taskDefinitionArn` carries the pinned revision. Also observe once whether a placement failure (for example, no memory free) shows up as an email or as `TargetErrorCount` (unverified; the alert rules only see tasks that were created). (2026-11-23: implemented and reviewed; the first-run check waits for Task 5 Step 6.) (2026-11-24: Open Door's first scheduled run at 21:20 UTC ran `opendoor-cleanup:1`, the pinned revision, in group `scheduled`, and exited 0. Whether a placement failure emails or shows only as `TargetErrorCount` is still unobserved: it needs a real placement failure.)
- [ ] **Step 4:** Confirm `docs/runbooks/incident.md`'s "AI spend spike" still says: "Set `/portfolio/<slug>/AI_MONTHLY_BUDGET_USD` to `0` and run `aws ecs update-service --cluster portfolio --service <slug> --force-new-deployment`" (written in Phase 2's runbooks), and that `docs/runbooks/patching.md`'s "Pause and resume the scheduled jobs" works against the real schedules. (2026-11-23: the incident runbook is confirmed; the pause script was read against the code but cannot run until a schedule exists.)
- [x] **Step 5:** Run `npm test` and the synth. Expected: PASS. (2026-11-23: 14 files, 141 tests.)
- [x] **Step 6: Stop (commit, and a `cdk diff` and deploy of `PortfolioApps` with OK).** No app is live yet, so no schedule deploys. (2026-11-23: committed in PR #8; the first diff showed the four deploy roles gaining `ssm:PutParameter` on `*-revision`; a later commit narrows that to the exact `cleanup-revision` on the three apps with a job, none for Packwright, and tightens the schedule role; `PortfolioApps` deployed from the branch and checked, with 0 schedules.)

---

### Task 2: Packwright's deploy files (in `packwright`)

**Files (branch from `dev`):**
- Create: `deploy/ecs/web.json`, `deploy/ecs/service.json`, `deploy/deploy.sh`, `deploy/smoke.sh`, `deploy/deploy.test.ts`
- Modify: `.github/workflows/ci.yml` (the `deploy` job), `docs/DESIGN.md` (point Phase 8 at the deploy job), `CHANGELOG.md`

**`web.json`:**
- **Container:** `packwright`, port 3000, `memoryReservation` 256, `memory` 768, `stopTimeout` 30.
- **Health check:** the Dockerfile's `HEALTHCHECK` command (the `/health/live` fetch), interval 30, timeout 5, retries 3, start period 30.
- **Plain environment:**
  - `AUDIT_PUBLIC=true`
  - `TURNSTILE_HOSTNAMES=packwright.jameslittlefield.net`
  - `TRUST_PROXY_HOPS=1` (exactly)
  - `MCP_ALLOWED_HOSTS=packwright.jameslittlefield.net`
  - `AUDIT_READS_PER_IP_PER_DAY=5`
  - `AI_PACING_MULTIPLIER=3`
  - `AI_DAILY_FLOOR_USD=0.50`
- **No `NODE_ENV` entry at all.** The image sets `production`, and a blank value would override it (PLAN.md note).
- **`secrets`:** `MONGODB_URI`, `ANTHROPIC_API_KEY`, `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`, `AUDIT_IP_HASH_KEY`, and `AI_MONTHLY_BUDGET_USD`, each `valueFrom` `arn:aws:ssm:__REGION__:__ACCOUNT_ID__:parameter/portfolio/packwright/<NAME>`.
- Check every name against `apps/api/src/env.ts` before writing it.

**`smoke.sh` checks:**
- `GET /` returns 200 with `<div id="app">`.
- `GET /health` returns 200.
- `GET /api/audit/status` returns 200 with JSON holding `available`.

- [x] **Step 1: Write the failing tests** (`deploy/deploy.test.ts`, Vitest, reading the JSON and scripts as files):
  - `'names no NODE_ENV'`: no `environment` entry named `NODE_ENV`.
  - `'trusts exactly one proxy hop'`: `TRUST_PROXY_HOPS` is `'1'`.
  - `'keeps every secret in SSM'` (Review Focus 4): no `environment` name matches `/KEY|SECRET|PASSWORD|TOKEN|URI|URL/`, and every `secrets[].valueFrom` starts with `arn:aws:ssm:__REGION__:__ACCOUNT_ID__:parameter/portfolio/packwright/`.
  - `'is hardened'`: `readonlyRootFilesystem`, the `/tmp` tmpfs, `drop: ['ALL']`, `no-new-privileges`, and `user` absent or non-root.
  - `'never traces the script'`: `deploy.sh` contains `set -euo pipefail` and not `set -x`.
  - **Review Focus 1:** `'stops before the service when setup fails'`: run `deploy.sh` with a fake `aws` on `PATH` (a shell script recording its calls) for a repo that has a `setup.json`, where the fake returns `exitCode: 1` for the setup task. It exits 1, and no `update-service` or `create-service` call was recorded. Packwright has no setup, so put this test in a fixture folder and run it against the shared script logic.
  - `'creates the service the first time and updates it after'`: with the fake `aws`, `describe-services` returning nothing leads to `create-service`, and `ACTIVE` leads to `update-service`.
- [x] **Step 2:** Run it. Expected: FAIL.
- [x] **Step 3:** Implement the files and the CI `deploy` job per the deploy contract.
- [x] **Step 4:** Run the repo's full checks and `actionlint` on the workflow. Expected: PASS. (2026-11-23: 19 deploy tests, full suite 3356, actionlint 1.7.12 and shellcheck 0.11.0 clean.)
- [x] **Step 5: Stop (commit, then push and PR into `dev`, each with OK).** Tell James the PR number for review. (2026-11-23: Packwright PR #128 into `dev`, commit d09ad3f, after a task review and two `/code-review medium` passes; 27 deploy tests, full suite 3364.)

---

### Task 3: Packwright goes live

- [x] **Step 1 (James): Secrets.** In Parameter Store, create these under `/portfolio/packwright/`, following `docs/secrets.md`: (2026-11-23: all six present, checked by name, type and shape without printing values; Atlas user `packwright` on `barcodeCluster`, network access `52.207.122.198/32`; Turnstile widget `portfolio apps` for the four hosts.)
  - SecureStrings: `MONGODB_URI` (Atlas, naming database `packwright`), `ANTHROPIC_API_KEY`, `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`, `AUDIT_IP_HASH_KEY` (`openssl rand -hex 32`).
  - A String: `AI_MONTHLY_BUDGET_USD` = `0`.
- [x] **Step 2: Repo settings** (Claude, with OK): the three variables and the `production` environment (required reviewer James, `prevent_self_review` false, branch `main` only), **before Step 3's merge to `main`**. Read the environment back to confirm the reviewer. (2026-11-23: done and read back: reviewer musicteachj, `prevent_self_review` false, branch policy `main`. `/portfolio/packwright/AI_MONTHLY_BUDGET_USD` created as String `0`.)
- [x] **Step 3: Release** (OK): after Task 2's PR merges, fast-forward `main` to `dev` (`git push origin dev:main`, with no merge commit). The deploy job runs. Watch it to green. (2026-11-23: `main` fast-forwarded to b2ab505; the first deploy was refused at OIDC sign-in, fixed by PR #9 (immutable subjects); the re-run deployed `packwright-web:1`. Then PR #129 (`--provenance=false --sbom=false`) released as `packwright-web:2`.)
- [x] **Step 4: First checks at budget 0:** (2026-11-23, in progress: `(production)` log line ✅; checks 1, 2, 4, 5, 7, 8 (0 critical; 6 high in Debian base packages), 9 and 10 (116.8 MiB of 768) ✅; check 3 ✅ (a phone on cellular is logged with its carrier IP); check 6 ✅ (reading is open by link by design, and every change or delete without the saving browser's edit token gets 403); the Atlas TTL index ✅ (`labeldocuments` index `updatedAt_1`, TTL 604800, checked by James); check 11 after the budget is on.)
  - The startup log line says `(production)`.
  - `db.labeldocuments.getIndexes()` on Atlas shows `expireAfterSeconds: 604800`.
  - Go-live checks 1 to 11. For check 9 (the dummy Turnstile token), use `POST /api/audit/ghs` with `X-Turnstile-Token: XXXX.DUMMY.TOKEN.XXXX` and body `{}`. A 403 `bot-check` is correct, and a 400 means test keys are live.
- [x] **Step 5: Live switch** (OK for each): in `portfolio-infra`, set `live: true` for `packwright` (commit), deploy `PortfolioApps` (alarm actions), then `PortfolioLongLived` (the DNS pair). `dig packwright.jameslittlefield.net` resolves to the load balancer. Run go-live check 12, the failover drill. (2026-11-23: PR #10; `PortfolioApps` then `PortfolioLongLived` deployed; DNS resolves to the load balancer. Drill: at desired count 0, Route 53 failed over to the fallback page after about 4.5 minutes and the alarm reached ALARM after about 9.5; at 1, DNS returned after about 1 minute and the alarm cleared after about 3.)
- [x] **Step 6: GuardDuty's 30-day trial** (OK): (2026-11-23: skipped by James; recorded in the design's decisions log. Not repeated for the other apps.) `aws guardduty create-detector --enable --finding-publishing-frequency SIX_HOURS`. Note the end date in PLAN.md's to-do list.
- [x] **Step 7: Budget on** (OK): set `/portfolio/packwright/AI_MONTHLY_BUDGET_USD` to `10` and force a new deployment. Then go-live check 13, by James. (2026-11-24: local development moved to a `dev` workspace key and the old `packwright-key` disabled first; budget `10`, rolling restart, status `available: true`. Check 11 ✅ (the Turnstile widget drew and passed). Check 13 ✅ (James, one photo read: the reservation settled below its hold, and the month and day totals match it).)
- [x] **Step 8:** (2026-11-24: James added the connector in claude.ai with no sign-in; a check returned its failures, the checks it did not run, and its "what is not checked" notes. It connected without `MCP_ALLOWED_ORIGINS`, so no PR was needed.)
  - Hand-test the claude.ai connector against `https://packwright.jameslittlefield.net/mcp`. A check still returns its `declined` and `whatIsNotChecked` notes. If it sends an `Origin`, set `MCP_ALLOWED_ORIGINS` through a PR.
  - Update the Packwright row in `PLAN.md`.
  - Still open: tick Task 18 Step 12 of Packwright's plan in its next PR (the connector test passed 2026-11-24).

---

### Task 4: Open Door's deploy files (in `open-door`)

As Task 2, with these values, all from `open-door/docs/DEPLOY.md` ("The task definitions" has the JSON fragments to copy):
- **Families:**
  - `opendoor-web`: container `opendoor`, port 8000, 256/512, `stopTimeout` 30, user `10001:10001`.
  - `opendoor-setup`: `entryPoint` `["/app/setup.sh"]`, 256.
  - `opendoor-cleanup`: `entryPoint` `["/app/cleanup.sh"]`, 128.
- **Plain environment:**
  - `APP_ORIGIN=https://opendoor.jameslittlefield.net`
  - `FORWARDED_ALLOW_IPS=10.20.0.0/16`
  - `AI_TRANSPORT=anthropic`
  - `AI_PACING_MULTIPLIER=3`
  - `AI_DAILY_FLOOR_USD=1.00`
  - `AI_DAILY_BUDGET_USD=20`
  - `AI_SANDBOX_BUDGET_USD=0.50`
  - The three `SANDBOX_STARTS_*` values
- **Secrets:** as its notes' table, under `/portfolio/opendoor/` (not `open-door`), plus `AI_MONTHLY_BUDGET_USD`. The setup reads no keyring and no model key, and the cleanup reads only `CLEANUP_DATABASE_URL`.
- **Smoke:**
  - `GET /` returns 200.
  - `GET /api/v1/health` returns 200.
  - `GET /api/v1/assistant/availability` returns 200 with `available`.
- **Also update `docs/DEPLOY.md`:** change the prefix to `/portfolio/opendoor/`, move the budget into SSM, and point to the deploy job.
- **Its `CLAUDE.md` rules:** a release goes through a PR into `main`, and **the release PR restates the eval waiver for prompt 2026-11.5** (design 5.9, PLAN.md note).
- **Tests:** as Task 2, plus `'runs the setup with its own entry point'` and `'gives the cleanup only its database URL'`.

---

### Task 5: Open Door goes live

- [x] **Step 1 (James): Secrets** under `/portfolio/opendoor/`, per its notes. The database passwords come from `openssl rand -hex 32` (no `/` or `+` inside a URL), and the keyring is one line `1:<openssl rand -base64 32>`. Set `AI_MONTHLY_BUDGET_USD` = `0`. (2026-11-24: Claude created the three database URLs, the keyring and the IP hash key with `openssl` values that were never printed, and the budget at `0`, with James's OK. James created the Anthropic key in the Open Door workspace, and the Turnstile keys reuse the shared "portfolio apps" widget, because Open Door checks the token's hostname and action. All nine were checked by shape only.)
- [x] **Step 2: The database** (OK). Use a Session Manager shell on the server and the postgres container. Follow `open-door/docs/DEPLOY.md` "The database on the shared server" exactly: (2026-11-24: James ran it in a Session Manager browser shell. The password went from SSM to the clipboard and into `read -rs`, and was never shown. The output was `CREATE ROLE`, `CREATE DATABASE`, `REVOKE`, `CREATE EXTENSION`.)
  - `SET log_statement = 'none'; SET log_min_error_statement = 'panic';`
  - then `scripts/image/postgres-open-door.sql`, with `OD_OWNER_PASSWORD` set from the same SSM value, never echoed. The script holds no secret, so it reaches the server by pasting it through a heredoc into `docker exec -i <container> psql ... -v ON_ERROR_STOP=1` (see the command below).
  - **The password's only path** (the server's role is denied `/portfolio/*`, and Run Command is not used: SSM documents do not support `SecureString` references, and a value passed in would stay in the command's stored parameters). On the laptop, copy the owner's password out of its URL: `aws ssm get-parameter --with-decryption --name /portfolio/opendoor/MIGRATION_DATABASE_URL --query Parameter.Value --output text | sed -E 's#^[^:]+://[^:]+:([^@]+)@.*#\1#' | tr -d '\n' | pbcopy`. In the Session Manager shell: `sudo -i` (so the variable reaches `docker`), `read -rs OD_OWNER_PASSWORD && export OD_OWNER_PASSWORD` (paste; nothing echoes), then `PG=$(docker ps --filter label=com.amazonaws.ecs.task-definition-family=postgres --format '{{.Names}}')` and `docker exec -i -e OD_OWNER_PASSWORD "$PG" sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -h 172.17.0.1 -U postgres -d postgres -v ON_ERROR_STOP=1'` with the two `SET` lines and the script on stdin, through a heredoc whose delimiter is **quoted** (`<<'SQL'`), so the shell never expands a backtick or `$` in the SQL (the script already has a backtick pair, and a later `DO $$ ... $$` block would be rewritten silently; psql's own `:'od_owner_password'` and `\getenv` still work, because psql substitutes them, not the shell). The full shape:

    ```sh
    docker exec -i -e OD_OWNER_PASSWORD "$PG" sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -h 172.17.0.1 -U postgres -d postgres -v ON_ERROR_STOP=1' <<'SQL'
    SET log_statement = 'none'; SET log_min_error_statement = 'panic';
    <the script, pasted>
    SQL
    ```

    Then `unset OD_OWNER_PASSWORD`, `exit`, and clear the laptop's clipboard (`pbcopy </dev/null`).
  - **The superuser** logs in with `PGPASSWORD="$POSTGRES_PASSWORD"` inside the postgres container (psql does not read `POSTGRES_PASSWORD` itself).
- [x] **Step 3:** Repo settings, as Task 3 Step 2. (2026-11-24: the three variables and `production` were set and read back. The immutable OIDC subject was already on.)
- [x] **Step 4: Release.** **At quiet hours (US evening or later; PLAN.md note):** the release PR into `main` with the eval waiver, merged by James. The deploy job runs, including the setup task. (2026-11-24: prep PR #132, then release PR #133 restating the waiver. Its `/code-review medium` raised 2 retry-resilience findings and 4 nits, listed for Open Door's backlog by James's choice. Merged as merge commit `e96fee4` and tagged `v0.9.0`. Deploy run 45481973868 ran setup 0001 to 0020, both logins and the handbook, then smoke 3/3, and recorded `cleanup-revision` 1.)
- [x] **Step 5:** Go-live checks 1 to 11. Also confirm a `budget-sandbox` refusal tells the visitor they can start a new sandbox (PLAN.md note). (2026-11-24: 1, 2, 4, 5, 7, 8 (0 critical, 12 high in Debian base), 9 and 10 (opendoor 121.3 MiB of 512) passed at budget 0. Then, after live: 3 (carrier IP 174.230.4.4), 6, and 11 (real Turnstile, sandbox 201). The `budget-sandbox` text says "A new sandbox starts fresh" (read in `fixed_texts.py`, not triggered live).)
- [x] **Step 6:** `live: true` for `opendoor` (commit, run the revision check in Task 1's Interfaces, then deploy `PortfolioApps` and `PortfolioLongLived`). The cleanup schedule is created, pinned to the revision the release registered. Confirm the first run exits 0 (CloudWatch log `/portfolio/opendoor`) and run the Task 1 Step 3 check. Then check 12. (2026-11-24: portfolio-infra PR #12. The revision check passed. PortfolioApps added the schedule and PortfolioLongLived added the DNS failover. Check 12: Health check Failure about 4.7 min, fallback page shown, alarm about 9 min, Packwright unaffected. Back on 1 task: healthy at about 1.3 min, DNS about 2 min, alarm OK about 3 min. A browser left connected to the fallback through the drill got 200 HTML on API paths afterward. Quitting the browser fixed it, and the fallback answering 503 is a follow-up.)
- [x] **Step 7:** (2026-11-24: James moved local development to the `dev` workspace and disabled the old local key. Budget `20` plus a forced deployment gave `available: true`. Check 13: James's one question, on sick leave as Priya, was answered with citations §4.3 and CA-4.3, the AI mark, and the engine's balance. The log shows one guard call and three loop calls, all 200, and no settle warnings. The ledger query was skipped by James.)
  - Budget `20`, force a new deployment, then check 13.
  - Update the PLAN.md row.

---

### Task 6: Resume IQ's deploy files (in `smart-resume-builder`)

As Task 4 (copy Open Door's `deploy.sh`, `smoke.sh` and CI `deploy` job; Task 2's test list still applies), from `smart-resume-builder/docs/DEPLOYMENT.md`:
- **Families:**
  - `resumeiq-web`: container `resumeiq`, port 8000, 320/640, `stopTimeout` 120, user 1000.
  - `resumeiq-setup`: command `["python","manage.py","migrate","--noinput"]`.
  - `resumeiq-cleanup`: command `["python","manage.py","cleanup_demo"]`, **256 MiB** (PLAN.md note).
- **One shared environment for all three:**
  - `ALLOWED_HOSTS=resumeiq.jameslittlefield.net`
  - `CLIENT_URL=https://resumeiq.jameslittlefield.net`
  - `DEMO_MODE=true`
  - `RUN_MIGRATIONS=0`
  - `AI_PACING_MULTIPLIER=3`
  - `AI_DAILY_FLOOR_USD=0.50`
  - `AI_VISITOR_BUDGET_USD=0.15`
  - `DEMO_STARTS_PER_HOUR=15`
  - `DEMO_STARTS_PER_DAY=50`
  - `TURNSTILE_SITE_KEY` as a secret
- **Leave unset:** `DEBUG`, `DJANGO_ADMIN_ENABLED`, and `SECURE_SSL_REDIRECT`.
- **Secrets:** `SECRET_KEY`, `DATABASE_URL`, `ANTHROPIC_API_KEY`, `TURNSTILE_SECRET_KEY`, and `AI_MONTHLY_BUDGET_USD`.
- **Smoke:**
  - `GET /` returns 200 with `id="root"`.
  - `GET /health/ready` returns 200.
  - `POST /api/auth/login` returns 404.
  - `GET /api/demo/status` returns 200 with `"demo_mode":true`.
- **Before the release:** `main` holds no app today, so this repo's release is the merge of `dev` into `main` (design 3), with its own CLAUDE.md flow.

- [x] **Steps 1 to 4 (as Task 2):** the tests, then the files, then the checks. (2026-11-24: on branch `feat/ecs-deploy-files`, uncommitted. Copied from Open Door's `origin/dev` after PR #134: `deploy.sh` differs only in one header comment, and `head-of-main.sh` is byte-identical. `smoke.sh` keeps Open Door's timing rules, and its checks gained a method and an expected status for the login 404. The 68 deploy tests are in `server/tests/test_deploy.py` (pytest, so CI's server job runs them). The full server suite has 538 tests. actionlint 1.7.12 and shellcheck 0.11.0 are clean. Calls made: the web container's health check is `/health`, the setup gets 256 MiB, all three task definitions share one environment and one secrets list (settings refuse to start in production demo mode without both Turnstile keys), and the workflow's own cancel is limited to pull requests. The task review passed with 5 minor findings: 3 fixed, 2 left. `docs/DEPLOYMENT.md` now has the site key and the budget in SSM, with the budget starting at 0.)
- [x] **Step 5: Stop (commit, then push and PR into `dev`, each with OK).** (2026-11-24: commit fc7610b, Resume IQ PR #50 into `dev`, waiting for James's review and merge.)

---

### Task 7: Resume IQ goes live

- [x] **Step 1 (James): Secrets** under `/portfolio/resumeiq/`. Set `AI_MONTHLY_BUDGET_USD` = `0`. (2026-11-25: James created `ANTHROPIC_API_KEY` in the Resume IQ workspace. With his OK, Claude created `SECRET_KEY` (`secrets.token_urlsafe(50)`), `DATABASE_URL` (password `openssl rand -hex 32`, host `172.17.0.1`, database and role `resumeiq`) and the budget at `0`, and copied both Turnstile keys from `/portfolio/opendoor/` (the shared widget; Resume IQ checks the hostname and the action). No value was printed: each went through a private temporary file, never the command line. All six were checked by name, type and shape.)
- [x] **Step 2: Database** (OK). (2026-11-25: James ran it in a Session Manager browser shell; the password went from SSM to the clipboard and into `read -rs`, never shown. Output: `SET`, `SET`, `CREATE ROLE`, `CREATE DATABASE`, `REVOKE`.) Run the three statements from `docker/postgres-init/01-resumeiq-role.sql` as the superuser, under `SET log_statement = 'none'; SET log_min_error_statement = 'panic';`, with the local password replaced by `PASSWORD :'rq_password'` after `\getenv rq_password RQ_PASSWORD`. The password takes the same only path as Open Door's (Task 5 Step 2): copied on the laptop out of `/portfolio/resumeiq/DATABASE_URL`, pasted into `read -rs RQ_PASSWORD` in a root Session Manager shell, passed with `docker exec -i -e RQ_PASSWORD`, and the superuser logs in with `PGPASSWORD="$POSTGRES_PASSWORD"`. Run `psql` with `-v ON_ERROR_STOP=1`, so a failed statement stops the script, and feed it through the same quoted heredoc (`<<'SQL'`) shape as Task 5 Step 2, with `-e RQ_PASSWORD` in place of `-e OD_OWNER_PASSWORD`.
- [x] **Step 3:** Repo settings. (2026-11-25: the three variables and `production` were set and read back: reviewer musicteachj, `prevent_self_review` false, branch policy `main`. The immutable OIDC subject was already on.)
- [x] **Step 4:** Release into `main` (OK). The deploy runs the migrate task. (2026-11-25: version cut PR #51 (`1.0.0`; its review also led to tags `v0.16.0` and `v0.17.0`, which had never been created), then `main` fast-forwarded to `dev` at `ea3f213`. Deploy run 45695228210, approved by James: build and push 90 seconds, the setup applied every migration, service `resumeiq` created on `resumeiq-web:1`, smoke 4/4, `cleanup-revision` 1.)
- [x] **Step 5:** Go-live checks 1 to 11. (2026-11-25, at budget 0, through the load balancer: 1 ✅ (smoke 4/4, rerun by hand). 2 partly ✅: `/api/demo/status` says `ai_available: false`, reason `off`; the refusal of a live action waits for a browser session. 5 ✅: login, register and password reset 404; schema, docs and admin 404 (`/api/auth/me` answers 401, since guests use it). 7 ✅: the CSP has `challenges.cloudflare.com` in `script-src` and `frame-src`, plus HSTS, `nosniff`, `DENY` and `frame-ancestors 'none'`. 8 ✅: 0 critical (9 high, all Debian `openssl`). 9 ✅: a dummy token gets 403 `bot_check_failed`. 10 ✅: `docker stats` (James): resumeiq 130 MiB of 640, with packwright 131 of 768, opendoor 135.8 of 512, postgres 120.7 of 512 and the ECS agent 74.9 on the same server. 3 ✅, by the start limit in place of a log line showing the phone's IP: the phone on cellular started a demo (201, guest 1, 20:55:25 UTC) while the home IP was still at its hourly limit, and that IP got 429 at 21:06:25. Gunicorn's access log shows both requests came through the same load balancer node (`10.20.0.141`), so the key is not the node address. The code agrees: DRF's `get_ident` with `NUM_PROXIES=1` takes the rightmost `X-Forwarded-For` entry, the one the load balancer appends. 2 ✅ (the rest): on the phone, an AI action got the friendly "Live AI is off" message pointing at the free path. By design it answers 503 (`apps/ai/refusals.py`), which Django logs as an `ERROR` line. No alarm or metric filter reads those lines, but they are noise: a follow-up for Resume IQ is to log expected refusals below `ERROR`. 11 ✅ (James's laptop, on the phone's hotspot because the home IP was still at its limit): the real Turnstile widget drew and passed, and the demo started (201, guest 2, 21:08:30 UTC). 6 ✅: the editor link opened in a Chrome guest window got a 401 on its session refresh and never requested the résumé; James landed on the home page. No app log line shows the client IP (gunicorn logs the load balancer's address), so checks 3 and 4 use the start limit's count instead. **Order:** checks 3, 6 and 11 need the public hostname (a phone on cellular and the real Turnstile widget), so they ran after Step 6's `live: true`, as Open Door's did. Checks 4 and 10 also ran after it but did not need to. 4 ✅: 14 dummy starts from the laptop, each with a different forged leftmost `X-Forwarded-For`, plus check 9's one, made 15; the next got 429 `demo_rate_limited`. So the key ignores the forged entry. Those 15 counted starts came through both nodes (2 through `10.20.1.46`, 13 through `10.20.0.141`), and the 429 came while `10.20.0.141` had counted only 13, so the count is per client, not per node.)
- [x] **Step 6:** `live: true` (the cleanup schedule turns on, and its first run exits 0), then check 12. (2026-11-25: portfolio-infra PR #16. The revision check passed. `PortfolioApps` added the schedule (`resumeiq-cleanup:1`, `ENABLED`) and the alarm actions; `PortfolioLongLived` added the health check and the DNS failover pair. DNS resolves to the load balancer, and the Route 53 health check reports Success. Check 12 ✅ (21:12 UTC): at desired count 0, the health check failed and DNS moved to the fallback after about 4.4 min, and the alarm reached ALARM after about 9.4. The fallback page answered 200 ("Resume IQ is back shortly") and `/api/demo/status` 503. Packwright and Open Door stayed on the load balancer and answered 200. At 1, the target was healthy in 18 s, DNS was back after about 1.6 min, and the alarm was OK after about 3.8. The first scheduled run (20:51 UTC, a minute after the schedule was created) ran `resumeiq-cleanup:1`, the pinned revision, in group `scheduled`, started by `chronos-schedule/resumeiq-cleanup`, and exited 0 with stop code `EssentialContainerExited` (`guests_deleted=0 reservations_swept=0 reservations_pruned=0`).)
- [x] **Step 7:** Budget `10`, then check 13, then the PLAN.md row. (2026-11-25: budget `10` plus a forced deployment (stable in about 2 min, still `resumeiq-web:1`) gave `ai_available: true`. Check 13 ✅ (James, on his phone's demo): one Improve on a bullet, Anthropic 200, logged `reserved=863 actual=53 how=usage` (micro-dollars), with no settle warnings. After the budget was on (late: PLAN.md lists it as a step before go-live), James moved local development to a `dev` workspace key in `server/.env` (checked by shape only: set, and not the production key) and disabled the old local key in the Resume IQ workspace.)
- **Follow-ups from Resume IQ's go-live (2026-11-25):**
  - Resume IQ: expected AI refusals answer 503 by design, and Django logs each as an `ERROR` line; log them below `ERROR`.
  - Resume IQ: record the measured build and push time (90 seconds, run 45695228210) in `docs/DEPLOYMENT.md` and the build step's comment.
  - Resume IQ: no app log line shows the client IP, so go-live checks 3 and 4 used the start limit's count (see Step 5).
  - Open Door: its CI concurrency group is keyed by the commit alone, so a run by hand on `main` queues behind a push run waiting for approval (fixed in Resume IQ PR #50 by keying on event, branch and commit).
  - Every app: failed deploy attempts use up ECR's keep-5 images; only a server rebuild would notice (Resume IQ PR #50 review).
  - Packwright and Open Door: their final deploy guards are merged into `dev` but not released, so `main` still runs the older scripts. Packwright PR #131 has the stop-code rule and the 1-second minimum smoke delay; Open Door PR #134 has the stop-code rule, the head-of-main script and the timed smoke checks. Each goes out with that app's next release.

---

### Task 8: Folio's deploy files (in `brand-content-studio`)

As Task 4 (copy Open Door's `deploy.sh`, `smoke.sh` and CI `deploy` job; Task 2's test list still applies), from `brand-content-studio/docs/DEPLOY.md` ("ECS reference"):
- **`folio-web`:**
  - Container `folio`, port 8000, 512/1024, `stopTimeout` 30, user 10001.
  - Host volumes `/data/folio/storage` to `/app/storage`, and `/data/folio/chroma` to `/app/chroma`.
  - Its container health check from the notes.
  - `placementConstraints: [{ type: 'memberOf', expression: 'attribute:data-mounted == true' }]`, like PostgreSQL, so it never starts where `/data` is not mounted.
- **`folio-cleanup`:**
  - Command `["python","-m","app.jobs.cleanup"]`, 128 MiB.
  - The storage volume only, and the same `data-mounted` placement constraint.
  - Env `DATABASE_NAME=folio`, and secrets `MONGODB_URL` and `JWT_SECRET_KEY` (PLAN.md note).
- **Plain environment:** exactly the notes' list, with `FORWARDED_ALLOW_IPS=10.20.0.0/16`.
- **Secrets:** `MONGODB_URL`, `JWT_SECRET_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `UNSPLASH_ACCESS_KEY`, `TURNSTILE_SECRET_KEY`, and `AI_MONTHLY_BUDGET_USD`. `TURNSTILE_SITE_KEY` is also from SSM.
- **`service.json`: minimum 0%, maximum 100%** (Review Focus 2). Test `'never runs two copies on one data folder'`, and `'runs only where /data is mounted'` (both task definitions carry the constraint).
- **Smoke:**
  - `GET /` returns 200.
  - `GET /api/health` returns 200.
  - `POST /api/auth/login` returns 404.

- [x] **Steps 1 to 5 (as Task 2):** 2026-11-25: Folio PR #89 into `dev`, merged as `3f23ac1`.
  - **Copied from Resume IQ's released `main`:** `deploy.sh` differs only in one header line, `head-of-main.sh` is byte-identical, and `smoke.sh` keeps the same timing with Folio's three checks.
  - **No setup task.** The setup-failure tests run on a generated copy of `deploy/ecs` with a `setup.json`.
  - **Tests:** 87 deploy tests in `server/tests/test_deploy.py`. The full suite has 745 tests.
  - **Measured locally:** the first start on an empty database is ready in 4.5 s (arm64). The cleanup, with exactly its production environment under `--memory 128m`, exited 0 at about 37 MiB. It needs only `DATABASE_NAME`, `MONGODB_URL` and `JWT_SECRET_KEY`, since the serving checks run only in the web app's lifespan.
  - **Reviews:** Folio's Tier 2 gate ran: the task review, `/code-review high` (5 findings, accepted with reasons in the PR) and a full `/security-review` (no HIGH or MEDIUM).
  - **James's PR review (6 findings):**
    - Fixed: off `main`, runs cancel their older run again, while on `main`, runs are grouped by event and commit and never canceled. `PyYAML` is pinned. `DEPLOY.md` says the deployed image is rebuilt, not promoted.
    - Settings: "Leaked secrets (gitleaks)" is now a required check on Folio's `dev` and `main`, and on Resume IQ's `main`.
- [x] **New go-live check for Folio (from the task review):** at the first update deploy (the stop-then-start one), confirm the new task's `startedAt` is after the old task's `stoppedAt`, so two processes never share `/data/folio/chroma`. ✅ (2026-11-27, Task 9 Step 7: the old task stopped at 18:49:18 UTC and the new one started at 18:49:44.)

---

### Task 9: Folio goes live

Dates and times in this task are UTC.

- [x] **Step 1 (James): Secrets** under `/portfolio/folio/`, including the Unsplash key. Set the budget to `0`. (2026-11-25: James created `ANTHROPIC_API_KEY` (Folio workspace), `OPENAI_API_KEY` (Folio project), `UNSPLASH_ACCESS_KEY` and `MONGODB_URL` (Atlas user `folio`, `readWrite` on database `folio` only, on `barcodeCluster`) in the console. With his OK, Claude created `JWT_SECRET_KEY` (`openssl rand -hex 32`) and the budget at `0`, and copied the Turnstile keys from `/portfolio/opendoor/` (the site key as a String, per `docs/secrets.md`). All eight were checked by name, type and shape. The Anthropic key differs from the other apps' keys and from local development's.)
- [x] **Step 2:** Confirm in a Session Manager shell that `/data/folio/storage` and `/data/folio/chroma` are owned by `10001:10001` (Phase 2's boot script did this). (2026-11-25, James in Session Manager: `/data/folio`, `storage` and `chroma` are all `10001:10001 755`, and `/data` is `/dev/nvme1n1`, XFS. Claude's read-only Run Command `stat` was refused by its permission settings, so James ran it.)
- [x] **Step 3:** Repo settings, then the release (OK). **Folio's own rule wins here:** `docs/WORKFLOW.md` makes `dev` into `main` a PR with a merge commit (Tier 3 review: `/code-review` high to max and a full `/security-review`; no ultra review, James 2026-11-25), not a fast-forward. The `1.0.0` cut comes first. (2026-11-25: repo settings done and read back: the three variables, and `production` with reviewer musicteachj, `prevent_self_review` false, branch policy `main`. The immutable OIDC subject was already on, and gitleaks is required on `dev` and `main`. The release: cut PR #90 (`1.0.0`). The Tier 3 gate ran on the whole release diff (407 files) in a local worktree, because GitHub won't return a diff over 300 files. `/security-review` found no HIGH or MEDIUM. `/code-review high` found 3 bugs (the client cache across demo sessions on a shared browser, a visitor cap of 0, a stale 401), 1 load issue and 3 nits. The bugs and two nits were fixed in PR #92 (with two more raw-id bugs found next to them, and James's review of #92). The parse-thread limit and an em dash sweep went to the backlog, along with raw-fetch 401s: `brandFonts.ts` and `api/images.ts` call `fetch` directly, so a 401 there doesn't end the demo session the way the shared client does (a different bug from the stale 401 fixed in #92, where an old token's late 401 ended a newer session). Release PR #91 was merged as merge commit `eb8998b`, and deploy run 45731442981 (2026-11-26 00:54 UTC), approved by James, built and pushed in 79 s, created `folio` on `folio-web:1` (min 0 / max 100, on the `data-mounted` instance), passed smoke 3/3, and wrote `cleanup-revision` 1.)
- [x] **Step 4:** The first start seeds the demo from the checked-in embeddings, at no cost (PLAN.md). Confirm the seed report in the log. (2026-11-26 00:57 UTC: "Demo seed checked: created" the demo user, the workspace, the five corpus assets, the vector collection, the chunk counts, the logo, exemplars, brand images and a template, then "Application startup complete", with no error.)
- [x] **Step 5:** Go-live checks 1 to 11. Run 1, 2 (the status), 4, 5 and 7 to 10 at budget 0 before Step 6. Check 4 ran later, with check 3, because Folio logs the real client and the forged-header test needs the public hostname. (2026-11-26, at budget 0, through the load balancer: 1 ✅ smoke 3/3, rerun by hand. 2 partly ✅: `/api/status` says `live_ai_available: false`, reason `off`. 5 ✅: `POST /api/auth/login` 404, and `/docs`, `/redoc` and `/openapi.json` answer the SPA's `index.html` (the API docs are off in production). 7 ✅: the CSP has `challenges.cloudflare.com` in `script-src` and `frame-src` and `frame-ancestors 'none'`, plus HSTS, `nosniff` and `DENY`. 8 ✅: 0 critical (9 high, all Debian `openssl`). 9 ✅: a dummy token on `/api/auth/demo-login` gets 403 `bot_check_failed`. 10 ✅: `docker stats` (James): folio 189.5 MiB of 1 GiB (18.5%). 3 ✅ (James's phone on cellular): the demo started (`POST /api/auth/demo-login` 200), and Folio's uvicorn access log, which rewrites the client from `X-Forwarded-For` through `FORWARDED_ALLOW_IPS`, shows the carrier IP (`174.230.x.x`), not `10.20.x.x`. 2 ✅ (the rest): the start page shows "Live generation is paused right now" with the examples as the main button, and Generate gives the paused message. 4 ✅, without the 15-request test because Folio logs the real client: two dummy starts from the laptop with forged leftmost `X-Forwarded-For` values (`203.0.113.7`, `198.51.100.9`) were both logged under the home IP (`73.43.x.x`), and neither forged address appears in the log. The rate limiter keys on that same client address (`test_proxy_headers.py` covers the forged case). 11 ✅ (James's laptop, Chrome): the real Turnstile widget drew and passed, and the studio opened. 6 ✅ (2026-11-27, after check 13): a Chrome guest window started its own demo, and its History did not show James's generation. With the guest's token, GET, PATCH (`{"image":null}`) and DELETE on that generation's API address all returned 404, and James's own History still showed it afterward. Folio has no per-generation page, so the address came from the first window's console.) Checks 3, 11 and the rest of 2 need the public hostname, so they come right after Step 6's `live: true`, as for Open Door and Resume IQ. Check 6 needs a real generation too, so it runs under Step 7, after check 13.
- [x] **Step 6:** `live: true` (the cleanup schedule turns on, and its first run exits 0), then check 12. (2026-11-26: portfolio-infra PR #17. The revision check passed (`folio-cleanup:1`: the image from `eb8998b`, the `storage` volume only, `data-mounted`, user `10001`, not privileged, read-only root). `PortfolioApps` added the schedule and the alarm actions; `PortfolioLongLived` added the health check and the DNS failover pair. DNS resolves to the load balancer, and the health check reports Success. The first scheduled run (01:04 UTC) ran `folio-cleanup:1` in group `scheduled` and exited 0 with `EssentialContainerExited` (`swept=0 pruned=0 expired_generations=0 orphaned_documents=0 expired_sessions=0`). Check 12 ✅ (01:13 UTC): at desired count 0, the health check failed after about 4.5 min, DNS moved to the fallback after about 4.8, and the alarm reached ALARM after about 9.5. The fallback answered 200 ("Folio is back shortly") and `/api/status` 503. Packwright, Open Door and Resume IQ stayed on the load balancer and answered 200. At 1, the target was healthy in 19 s, DNS was back after about 1.9 min, and the alarm was OK after about 3.3 (alarm history). The restart reopened the data volume: "Demo seed checked: created nothing, repaired nothing".)
- [x] **Step 7:** Budget `10`, then check 13, then the PLAN.md row. **Check 6 (cross-visitor) runs here, after check 13:** at budget 0 a visitor can't create work, so the test needs that one real generation. (2026-11-27: first, James moved local development to `dev` workspace keys in `server/.env`, for Anthropic and for OpenAI (a separate project), and disabled the old local keys. Checked by shape only: both set, the right prefix, no quotes or spaces, and neither equal to its production key. Then, with his OK, the budget went to `10` (parameter version 2) and a forced deployment ran Folio's first stop-then-start update: the old task stopped at 18:49:18 UTC and the new one started at 18:49:44, still `folio-web:1`, healthy. Folio had no target from 18:47:34 (deregistered, then the 90 s drain and the stop) to 18:49:36 (the new target registered), so the load balancer answered 503 for about 2 minutes. `HealthyHostCount` had no data for 18:47 and 18:48, but `folio-no-healthy-host` stayed `OK`: no email and no failover. A later release could still alarm (PR #17 review, item 1). `/api/status` gave `live_ai_available: true`, reason `available`. Check 13 partly ✅ (James, laptop Chrome): one LinkedIn post, `POST .../generate/text` 200, with one OpenAI embeddings call and one Anthropic call, both 200, and no warnings or errors in the log. Folio logs no settle line, and Claude's read-only query of `ai_spend_calls` was refused by its permission settings, so the ledger row was not read. The Atlas read of that row was skipped by James's choice (2026-11-28), as for Open Door. Check 6 ✅, recorded under Step 5. PLAN.md rows updated.)

---

### Task 10: Wrap-up (`portfolio-infra`)

- [x] **Step 1:** Run every app's go-live list once more on the final state. Confirm all four alarms are `OK`, and that the AWS budget's forecast is near the design's $72 hosting estimate. (2026-11-27 and 28 UTC, on `opendoor-web:1`, `packwright-web:3`, `resumeiq-web:1` and `folio-web:1`, all four with live AI available. Rerun on all four: 1 ✅ (smoke 3/3, 3/3, 4/4, 3/3 through the load balancer), 5 ✅ (`POST /api/auth/login` 404 everywhere; `/docs`, `/redoc` and `/openapi.json` are 404 or the app's own page, never API docs), 7 ✅ (CSP with `challenges.cloudflare.com`, HSTS, `nosniff`, and frame protection: `frame-ancestors 'none'`, or `X-Frame-Options: SAMEORIGIN` on Packwright), 8 ✅ (0 critical in each deployed image's scan), 9 ✅ (a dummy token gets 403 from each bot check; Open Door's needs its own `Origin`, or its same-origin guard answers first). Checks 3, 6, 11, 12 and 13 keep their recorded results: rerunning them needs James's phone or browser, an outage, or paid AI calls. Check 4 keeps its result too: the proxy-trust settings it tests are in the same task-definition revisions, behind the same load balancer, as when it passed. Check 2 can't run while the budgets are on. Check 10 is under Memory below. Folio's check 13 ledger row is skipped by James's choice, as for Open Door. All 13 alarms `OK`, including the four `<slug>-no-healthy-host` alarms. **Cost** (two Cost Explorer calls, James's OK): since the stacks went up, AWS runs about $2.20 a day (2026-11-23 to 27), about $66 a month, under the design's $72. The budget's own forecast for November is $52.80 ($50.72 actual, 2026-11-28). At the daily rates, November would come to about $57: the month started on other spend (about $2.16 a day to 2026-11-16, then $0.78 a day until the stacks went up). By service for November so far: load balancing $14.58, VPC (public IPv4) $10.87, ECS $9.39, CloudWatch $8.25, EC2 $4.48, WAF $1.33, the rest under $1 each. **Memory** (check 10, `docker stats` by James, 2026-11-28): folio 179.3 MiB of 1 GiB, resumeiq 120.3 of 640, packwright 134.6 of 768, opendoor 137.7 of 512, postgres 117.7 of 512, and the ECS agent 77.4.)
- [x] **Step 2:** Update `PLAN.md`: (2026-11-28: done.)
  - Phase 3 done.
  - Phase 4 ready: the portfolio links, which come after the rewrite launches.
  - Each app's measured memory, for tuning reservations later.
- [x] **Step 3: Stop (commit).** (2026-11-28: committed with James's OK on branch `phase-3-wrap-up`.)

## Calls made in this plan (for James to check)

1. **Every app first deploys with its budget at $0,** so no AI money can move until its checks pass. The budget is turned on as the last step.
2. **The budget lives in SSM, not the task definition,** so the off switch needs no commit or release.
3. **The deploy job is added to each repo's existing CI workflow**, not a separate workflow. That way it runs on `main` (which the `production` environment requires) and only after that run's checks pass.
4. **The smoke tests reach each app through the load balancer by name** (`curl --connect-to`), so the first deploy can be checked before its DNS record exists.
5. **A required reviewer on every `production` environment** (changed 2026-11-22, James; design section 8). Every deploy waits for James's approval click, because a compromised deploy of one app is treated as reaching the shared server. This replaces the earlier call that the merge alone was the approval.
6. **Scheduled jobs run a pinned revision** (design section 8, 2026-11-22). `deploy.sh` records each job's new revision in SSM, and the schedule takes it only at the next `PortfolioApps` deploy. The cost: a release that changes a job needs that infra deploy (with its revision check) before the job runs the new code.
