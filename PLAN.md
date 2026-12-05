# Master plan: portfolio AI apps on AWS

This is the hub for getting James's four AI portfolio apps live on AWS, so recruiters and hiring managers can try them in one click with no sign-up, under a hard AI budget. Each app has its own detailed plan in its own repo. This file holds the phases, the status of each, the rules every app shares, and how to start a fresh chat on any piece.

- **Design (the spec):** [`docs/design/2026-11-18-portfolio-apps-aws-deployment-design.md`](docs/design/2026-11-18-portfolio-apps-aws-deployment-design.md) (v2.1). Every plan argues from it. Change the design only with James's OK, and record why in its decisions log.
- **Repos:** all are siblings under `/Users/jameslittlefield/Documents/github_things/`:
  - `smart-resume-builder` (Resume IQ)
  - `brand-content-studio` (Folio)
  - `packwright`
  - `open-door`
  - `my-portfolio`
  - `portfolio-infra` (this repo)

## Status

Update the row for your piece at the end of every session: what's done, what's next, the date.

| Phase | Piece | Plan | Status | Updated |
|---|---|---|---|---|
| 0 | Security quick wins | This file, Phase 0 | AWS key trimmed (3 unused policies removed, deploy re-run green), root MFA and root email 2-step on, GitHub MFA on (2026-11-22). Unsplash production access waiting on review. Next: MFA on the other accounts and the registrar lock (before Phase 2 touches them, at the latest before go-live), GitHub repo settings done (2026-11-22) | 2026-11-22 |
| 1 | Packwright local readiness | `packwright/docs/plans/2026-11-19-portfolio-demo-readiness.md` | Done: local checks passed (Task 18, 2026-11-22), memory 152.7 MiB of 768. Merged into `dev` through PRs #121 to #127. The real Turnstile widget was checked locally with test keys, and live with real keys on 2026-11-24. **Live since 2026-11-24** (Phase 3 Task 3); the claude.ai connector works against `/mcp` | 2026-11-24 |
| 1 | Open Door local readiness (its Phase 9a) | `open-door/docs/plans/2026-11-19-phase-9a-demo-readiness.md` | Done: merged into `dev` (PR #130, 2026-11-21) after an independent review. Deploy contract in `open-door/docs/DEPLOY.md`. **Live since 2026-11-24** (v0.9.0, Phase 3 Task 5) | 2026-11-24 |
| 1 | Resume IQ local readiness | `smart-resume-builder/docs/superpowers/plans/2026-11-19-demo-mode-and-deploy-readiness.md` | Done (0.17.0): merged into `dev` (PR #49, 2026-11-21) after an independent review. Deploy notes in `smart-resume-builder/docs/DEPLOYMENT.md`. **Live since 2026-11-25** (1.0.0, Phase 3 Task 7) | 2026-11-25 |
| 1 | Folio local readiness | `brand-content-studio/docs/superpowers/plans/2026-11-19-demo-sessions-and-deploy-readiness.md` | Done: merged into `dev` (PR #86, 2026-11-21) after an independent review. Deploy notes in `brand-content-studio/docs/DEPLOY.md`. **Live since 2026-11-26** (1.0.0, Phase 3 Task 9; budget on 2026-11-27) | 2026-11-27 |
| 2 | AWS foundation (CDK in this repo) | `docs/plans/2026-11-22-phase-2-aws-foundation.md` | Tasks 1 to 13 done. All three stacks deployed and checked (2026-11-22), reboot drill passed, PostgreSQL 17 healthy, alerts confirmed. The portfolio site deploys through GitHub OIDC with James's approval; the old key, its user, and three secrets are deleted (2026-11-23). Runbooks merged. Anthropic workspaces, limits, and alerts set. Left for Phase 3 go-live: Cloudflare Turnstile, MongoDB Atlas, the OpenAI limit, and each app's keys. Follow-up in `my-portfolio`: two flaky e2e tests | 2026-11-23 |
| 3 | Deploy each app, go-live checks | `docs/plans/2026-11-22-phase-3-deploy-and-go-live.md` | **Done (2026-11-28), with one exception:** James's Phase 0 to-do (MFA on the Google account, OpenAI, Voyage, Cloudflare and MongoDB Atlas, and the registrar's transfer lock) was due before go-live and is still open; finish it before the resume goes out with Resume IQ and Folio. All four apps are live: **Packwright** at packwright.jameslittlefield.net (2026-11-24, budget $10), **Open Door** at opendoor.jameslittlefield.net (2026-11-24, v0.9.0, budget $20), **Resume IQ** at resumeiq.jameslittlefield.net (2026-11-25, 1.0.0, budget $10) and **Folio** at folio.jameslittlefield.net (2026-11-26, 1.0.0, budget $10 from 2026-11-27). Each passed its go-live checks, except that Folio's check 13 is the log half only. Task 10 reran the free ones on all four (smoke, closed routes, headers, image scans, the dummy bot token), and all 13 alarms are `OK`. Folio's ledger row for check 13 was skipped by James's choice, as for Open Door. **Memory** (`docker stats`, 2026-11-28; for tuning reservations later): Folio 179 MiB of 1 GiB, Open Door 138 of 512, Packwright 135 of 768, Resume IQ 120 of 640, PostgreSQL 118 of 512, the ECS agent 77. **Cost:** AWS runs about $2.20 a day since the stacks went up (about $66 a month, under the design's $72); the budget forecasts $52.80 for November (2026-11-28). Task 1's placement-failure observation still needs a real failure. Follow-ups (Task 7 Step 7): Resume IQ's refusal log level and build time, Open Door's CI concurrency group, ECR keep-5, and Packwright's and Open Door's final deploy guards (PRs #131 and #134), merged into `dev` but not yet released to `main`. Folio's backlog from its release review: the parse-thread limit, an em dash sweep, and raw-fetch 401s in `brandFonts.ts` and `api/images.ts`. A Folio release has about 2 minutes of 503 while it stops and starts, and could send a no-healthy-host email (PR #17 review) | 2026-11-28 |
| 4 | Portfolio links, then the resume goes out | `my-portfolio` (after its rewrite launches) | **Open Door and Packwright done** (deployed 2026-11-24, `my-portfolio` PRs #83 and #84): their Live demo and Code links are on, every project names the 5.5 model it runs, and their stale lines from design 5.8 are fixed. The site's `/resume.pdf` is the new resume, linking to both apps. The rewrite, Open Door, and Packwright are all live, so the resume can go out. **Resume IQ and Folio done** (deployed 2026-11-28, `my-portfolio` PRs #86 and #87): their Live demo and Code links are on, their stale lines from design 5.8 are fixed, and both case studies carry the demo-mode note. The resume lists only Open Door and Packwright, so it did not change. Only the videos are left | 2026-11-28 |

The portfolio rewrite (`my-portfolio`, branch `nuxt-rewrite`) launches on its own track, with its own Phase 6 and 7 plans. It isn't tracked here.

## How to start a fresh chat on a piece

Open the chat in `/Users/jameslittlefield/Documents/github_things` and paste the prompt for the piece. Each prompt points the chat at this file, the app's plan, and the repo's own rules.

**Packwright**
> Work on Packwright's portfolio demo readiness. First read `portfolio-infra/PLAN.md` (master plan and shared rules), then `packwright/docs/plans/2026-11-19-portfolio-demo-readiness.md`, then `packwright/CLAUDE.md`. Continue from the first unchecked task, using the superpowers:subagent-driven-development skill. Follow every stop in the plan. Never commit, push, merge, or open a PR without my explicit OK, and make no paid API calls. At the end of the session, tick off finished steps in the plan and update Packwright's row in the master plan's status table.

**Open Door**
> Work on Open Door's Phase 9a demo readiness. First read `portfolio-infra/PLAN.md` (master plan and shared rules), then `open-door/docs/plans/2026-11-19-phase-9a-demo-readiness.md`, then `open-door/CLAUDE.md`. Continue from the first unchecked task, using the superpowers:subagent-driven-development skill. Follow every stop in the plan. Never commit, push, merge, or open a PR without my explicit OK, and make no paid API calls. At the end of the session, tick off finished steps, update Open Door's ROADMAP status table, and update its row in the master plan's status table.

**Resume IQ**
> Work on Resume IQ's demo mode and deploy readiness. First read `portfolio-infra/PLAN.md` (master plan and shared rules), then `smart-resume-builder/docs/superpowers/plans/2026-11-19-demo-mode-and-deploy-readiness.md`, then `smart-resume-builder/CLAUDE.md`. Continue from the first unchecked task, using the superpowers:subagent-driven-development skill. Follow every stop in the plan. Never commit, push, merge, or open a PR without my explicit OK, and make no paid API calls. At the end of the session, tick off finished steps in the plan and update Resume IQ's row in the master plan's status table.

**Folio**
> Work on Folio's demo sessions and deploy readiness. First read `portfolio-infra/PLAN.md` (master plan and shared rules), then `brand-content-studio/docs/superpowers/plans/2026-11-19-demo-sessions-and-deploy-readiness.md`. Continue from the first unchecked task, using the superpowers:subagent-driven-development skill. Follow every stop in the plan. Never commit, push, merge, or open a PR without my explicit OK, and make no paid API calls. At the end of the session, tick off finished steps in the plan and update Folio's row in the master plan's status table.

**Suggested order:**
- Packwright, Open Door, Resume IQ, Folio, matching the design's priority: the two apps on the resume come first.
- The repos are independent, so two chats can run at once if James can keep up with the reviews.
- Phase 2 starts once Packwright and Open Door have finished Phase 1.

## Rules for every chat

- **James approves every commit, push, merge, branch switch that rewrites history, PR, and AWS change, one at a time.** Show the diff summary and the proposed message, then wait for his explicit OK.
- **No paid API runs** (Anthropic, OpenAI, Voyage) without James's OK for that run. Before launch, the answer to "expensive paid runs" is no (James, 2026-11-18). Tests use fakes, recorded fixtures, and Cloudflare's Turnstile test keys.
- **Writing:** American English everywhere, and no em dashes in any file, comment, visitor copy, commit, or PR text.
- **Follow each repo's own `CLAUDE.md` and conventions** (review ladders, changelog rules, doc checks, test commands).
- **Other chats may be running at the same time** in the other repos. Never stop, restart, or remove a Docker container, volume, or process that belongs to another repo. Known shared ports on James's machine:
  - 27017: Packwright's Compose MongoDB and Folio's Compose MongoDB.
  - 8000: the default dev API port for Open Door, Resume IQ, and Folio.
  - 5173: the Vite default for all four.

  If a port is taken, run on another port, or ask James. In the status table, edit only your own app's row.
- **A conflict between a plan and the design** is resolved by the design. If the design looks wrong, stop and ask James, and don't improvise. Record any change in the design's decisions log.

## Shared conventions (all four apps)

These are copied from the design (sections 5.2, 5.3, 5.10). The per-app plans use exactly these names and values.

**Turnstile (bot check)**
- `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY`.
- The site key is served by the server at runtime, never baked into a build.
- The server verifies each token with Cloudflare's siteverify, including hostname and action, and fails closed.
- Tests mock siteverify. Local dev uses Cloudflare's documented test keys (check them against Cloudflare's docs before use):
  - always-pass site key `1x00000000000000000000AA`, with secret `1x0000000000000000000000000000000AA`
  - always-fail secret `2x0000000000000000000000000000000AA`
- The CSP allows `https://challenges.cloudflare.com` in `script-src` and `frame-src`.
- **Each app checks the token's hostname against its own host,** so a token from one app can't be replayed on another:
  - Packwright: `TURNSTILE_HOSTNAMES`
  - Resume IQ: `ALLOWED_HOSTS`
  - Folio and Open Door: `APP_ORIGIN`
- **Cloudflare's test secrets are answered locally,** since their real answers report hostname `example.com`. Production refuses the test keys.

**AI budget settings**

| Setting | Open Door | Packwright | Resume IQ | Folio |
|---|---|---|---|---|
| `AI_MONTHLY_BUDGET_USD` | 20 | 10 | 10 | 10 |
| `AI_PACING_MULTIPLIER` | 3 | 3 | 3 | 3 |
| `AI_DAILY_FLOOR_USD` | 1.00 | 0.50 | 0.50 | 0.50 |
| Per-visitor allowance | `AI_SANDBOX_BUDGET_USD=0.50` per sandbox | `AUDIT_READS_PER_IP_PER_DAY=5` | `AI_VISITOR_BUDGET_USD=0.15` per guest (lifetime) | `AI_VISITOR_BUDGET_USD=0.15` per session |
| Demo starts per IP | `SANDBOX_STARTS_PER_HOUR=15`, `SANDBOX_STARTS_PER_DAY=50` | n/a | `DEMO_STARTS_PER_HOUR=15`, `DEMO_STARTS_PER_DAY=50` | `DEMO_STARTS_PER_HOUR=15`, `DEMO_STARTS_PER_DAY=50` |

- `AI_MONTHLY_BUDGET_USD=0` means live AI off. Every AI action is refused cleanly with the friendly free-path message. Setting it and restarting is the clean off switch for an app. Disabling its Anthropic key is the instant backstop.
- **Per-visitor allowances** are checked at settled cost: a call is admitted while the visitor has any allowance left, so a visitor can go over by at most one call. The site budget still reserves the full worst case for every call.
  - Open Door keeps its existing sandbox check (the worst case must fit within `AI_SANDBOX_BUDGET_USD`, ADR 0011), since its $0.50 holds a question's reservation.
- Open Door keeps `AI_DAILY_BUDGET_USD` as an optional hard daily ceiling.

**Pacing** (UTC days and months)
- `allowance_today = min(left_this_month, max(multiplier x left_this_month / days_left_including_today, floor))`
- `left_this_month` = budget minus (settled + open reservations dated before today in this month).
- Admit a reservation only if today's (settled + open) plus the reservation fits within `allowance_today`.

**Ledger**
- Its own table or collection, not tied to user rows and not in a cache. Integer micro-dollars. Atomic conditional updates. No lock held across a model call.
- **Reserve** the worst case per attempt: input (via Anthropic's free `count_tokens` endpoint, or a safe bound) plus the full `max_tokens`, at the price of every model that might serve it.
- **SDK automatic retries are off.** Any retry is app code with its own reservation.
- **Settle:**
  - Use the sum of `usage.iterations` when a server-side fallback ran, otherwise `usage`. Price by the model that served.
  - Settle inside the call wrapper, before raising on a refusal, a `max_tokens` cut-off, or an unparseable reply.
  - Keep the full reservation on a timeout, connection error, or unknown outcome.
  - Settle to $0 on known-unbilled failures (updated 2026-11-19). These requests are rejected before any work is done:
    - 401, 403, 402
    - a 400 workspace or organization usage-limit error, or a 400 saying the credit balance is too low
    - **any 429**, the plain rate limit included
    - a 529 or overloaded error before any output

    Every other error keeps its reservation.
  - A sweeper charges reservations older than 10 minutes at the reserved amount.
- **Reference implementation:** `open-door/apps/api/app/ai/budget.py` and `pricing.py`.

**Prices** (per million tokens, input / output)

| Model | Price | Cache read |
|---|---|---|
| Opus 5.5 | $4 / $20 | $0.20 |
| Sonnet 5.5 | $2 / $10 | $0.10 |
| Haiku 5.5 | $0.10 / $0.50 | n/a |
| Opus 5 and Opus 4.8 (fallbacks) | $5 / $25 | n/a |

**Friendly refusals**
- Every refusal points at the app's free path, never a raw error.
- A public, cached status flag tells the UI when today's live budget is used, before the visitor starts a demo or solves Turnstile.

**Health checks**
- A shallow liveness check (no database) is used by the load balancer and the container check.
- A deep readiness check (database, short timeouts, 503 on failure) is used for smoke tests.

| App | Liveness | Readiness |
|---|---|---|
| Open Door | `/api/v1/health/live` | `/api/v1/health` |
| Resume IQ | `/health` | `/health/ready` |
| Folio | `/api/health/live` | `/api/health` |
| Packwright | `/health/live` (PR #124) | `/health` |

**Server settings**
- **Keep-alive:** 130 s on every server. That's above the load balancer's 120 s idle timeout.
- **Client IP:** trust only the load balancer, configured as a CIDR (the VPC range at deploy), never `*`. Each app has a test that a forged leftmost `X-Forwarded-For` doesn't change its rate-limit key.
- **Containers:** non-root, a `.dockerignore` that excludes `**/.env*`, graceful stop within 30 s (Resume IQ: 120 s).

**Retention and privacy copy**
- Retention: "removed from the app after 24 hours; backups up to 7 days; server logs (including IP addresses) 14 days".
- Privacy pages name every processor that app uses: Anthropic, OpenAI, Voyage, Cloudflare, Unsplash, AWS, MongoDB Atlas.

## Phase 0: security quick wins (design 5.10)

James's console and account actions:
- [x] **Check the portfolio's AWS access key.** Done 2026-11-22. Its user, `github-actions-deploy`, is the account's only IAM user (no console access). It was not admin, but had five AWS managed policies. The three the deploy never used (`AmazonEC2ContainerRegistryPowerUser`, `AmazonECS_FullAccess`, `IAMReadOnlyAccess`; ECS and ECR last used about 165 days earlier, by the retired apps) were removed, leaving `AmazonS3FullAccess` and `CloudFrontFullAccess`. A re-run of the portfolio's last push deploy passed its S3 sync and CloudFront invalidation. Only the `portfolio` repo holds AWS secrets. Phase 2 replaced the key with an OIDC role scoped to the bucket and the one distribution, and deleted the key and its user (2026-11-23); the account has no IAM users left.
- [ ] **Turn on MFA everywhere.** Done 2026-11-22: AWS root (authenticator app, no root access keys; a backup passkey is optional), the root email's Microsoft account (two-step verification), GitHub. Still to do, before Phase 2 sets those accounts up and at the latest before go-live: the Google account (it guards the Anthropic Console, which has no MFA setting of its own and signs in with Google or an emailed link), OpenAI, Voyage, Cloudflare, MongoDB Atlas, Unsplash (no official 2FA found; a unique password at least), and the domain registrar, with its transfer lock (registrar not yet named).
- [x] **Apply for Unsplash production access for Folio.** Applied 2026-11-21 (app renamed to Folio, three screenshots; credit fixes in Folio PRs #87 and #88). Waiting on Unsplash's review; until then the demo tier allows 50 requests an hour.

GitHub settings, done by James in the web UI or by a chat through `gh api`, with his OK for each:
- [x] Secret scanning and push protection: on for all four (turned on for `brand-content-studio` and `open-door` 2026-11-22).
- [x] Dependabot (2026-11-22, James's choice): alerts on for all four; security update PRs on for Open Door and Folio only. Those PRs only go to a repo's default branch, which is `main` for Packwright and Resume IQ, so those two get alerts only and their fixes are made on `dev`.
- [x] Branch protection on `open-door`'s `main` (2026-11-22), like the other three: required checks API, Web, E2E, Docs, Workflows, Leaked secrets (gitleaks), Vulnerable Python dependencies (pip-audit), Vulnerable web dependencies (npm audit); no force pushes or deletion.

The repo-level CI hardening is a task inside each app's plan: a gitleaks job, read-only default permissions, SHA-pinned actions, and weekly audits. No `dependabot.yml` for Folio and Packwright (James, 2026-11-19): security fixes only, through the setting above.

## Phase 1: app readiness, local only

Each app plan covers every change in the design that can be built and verified on James's machine with Docker: code, tests, Dockerfiles, CI hardening, copy, and docs. It ends with a local verification task that runs the production image and walks the go-live checks that can be done locally, plus an update to this status table. AWS-dependent items are listed at the end of each plan, under "Deferred to Phase 2/3".

## Phase 2: AWS foundation (plan to be written)

Write `docs/plans/<date>-phase-2-aws-foundation.md` in this repo when Packwright and Open Door finish Phase 1. Scope, from design 5.5, 5.7, and 5.10:
- **Tooling and account:** install the AWS CLI and CDK. The account baseline: root MFA, an admin user, CloudTrail, Access Analyzer, EBS default encryption, Cost Anomaly Detection, and a GuardDuty trial.
- **Portfolio key:** replace the portfolio's stored key with OIDC.
- **The CDK project in this repo**, in two parts:
  - **Long-lived:** DNS records, health checks, the certificate, the fallback site, the retained data volume.
  - **App:**
    - the standalone t3a.medium with a pinned AMI, IMDS locked down, and swap
    - the ECS cluster and the PostgreSQL service and roles
    - the ALB pinned to 2 subnets, and WAF with three rules
    - per-app IAM and OIDC roles, ECR, SSM parameter names
    - alarms, budgets, and the scheduled jobs
- **Outside AWS:**
  - Anthropic: four app workspaces plus a dev workspace, limits, and alerts. James sets the organization limit.
  - A Turnstile site for the four hostnames.
  - Atlas users and network access.
  - An OpenAI project limit.
- **The incident runbook.**

## Phase 3: deploy and go-live (done 2026-11-28)

For each app, in order (Packwright, Open Door, Resume IQ, Folio):
1. The release merge into `main` (James's OK).
2. The deploy workflow.
3. Setup or migration tasks. Folio seeds itself at startup from a checked-in embeddings file, so its production seed costs $0 (James, 2026-11-19).
4. Create the DNS failover pair.
5. The go-live checks from design 5.9 and 5.10, including the failover drill.

**Notes from the Phase 1 PR reviews (2026-11-21).** Phase 2 and 3 plans must carry these:
- **Every app:**
  - Confirm each Anthropic workspace's default inference region is global. US-only costs 1.1x, and the ledgers price the standard rate.
  - On each live host, confirm a dummy Turnstile token is refused.
  - Copy each app's read-only root, dropped capabilities, and `no-new-privileges` from its compose file into its ECS task definition.
- **Packwright:**
  - `TRUST_PROXY_HOPS=1` exactly.
  - Never declare `NODE_ENV` blank in the task definition. A blank value overrides the image's `production`, and every production safety rule keys on it. Check that the startup log line says `(production)`.
  - The free Turnstile check: POST to `/api/audit/ghs` with `X-Turnstile-Token: XXXX.DUMMY.TOKEN.XXXX` and body `{}`. A 403 `bot-check` means the token was refused, which is correct. A 400 means it passed, so the live host has test keys. No read is made either way.
- **Shared server (Phase 2):** with bridge networking, other containers on the host can reach an app's port directly and forge `X-Forwarded-For`. Trusting the load balancer by CIDR (the shared convention) closes that. Packwright's hop count does not.
- **Open Door:**
  - Deploy at quiet hours. A turn cut off by a stopped API is never settled, so its full reservation (about $0.27) stays on the visitor's $0.50 sandbox, and they have to start a new sandbox.
  - Check that the `budget-sandbox` refusal tells the visitor they can start a new sandbox.
  - The release PR into `main` restates the eval waiver for prompt 2026-11.5.
- **Resume IQ:** the hourly cleanup task gets 256 MiB (design 5.5 allows 128 to 256).
- **Folio:**
  - The host folders `/data/folio/storage` and `/data/folio/chroma` are owned by uid 10001, set in the instance user data. Otherwise the app refuses to start.
  - The cleanup task needs `JWT_SECRET_KEY`.
- **From the Phase 2 reviews (2026-11-22), for Phase 3:**
  - Each repo's `production` environment requires James's approval (reviewer) before a deploy runs, limited to `main`.
  - Scheduled jobs (EventBridge Scheduler) run a task definition ARN with an explicit revision, never the bare family.
  - `create-service` and `update-service` always pass the full task-definition revision ARN (the deploy role's `ecs:task-definition` condition denies calls without it).
  - Services and task definitions are created by each app's deploy workflow; slugs are `opendoor`, `packwright`, `resumeiq`, `folio`; secrets are listed in `docs/secrets.md`; nothing secret goes in a task definition's plain environment.
  - Stateful services (Folio) use the placement constraint `attribute:data-mounted == true`, like PostgreSQL.
  - The deploy roles have no `ecs:TagResource`. If a deploy script passes `--tags` or `--propagate-tags` to `create-service` or `run-task`, first add `ecs:TagResource` (scoped to the app's own service and tasks) to its deploy role.

## Phase 4: portfolio links

After the rewrite has launched, enable each "Live demo" link in `my-portfolio/app/data/projects.ts` and fix the stale copy (design 5.8). The resume goes out once the rewrite, Open Door, and Packwright are live and have passed their checks.

- [x] Open Door: Live demo and Code links on; infra line "ECS on EC2" (2026-11-24).
- [x] Packwright: Live demo and Code links on; Opus 5.5; infra line "ECS on EC2"; data line MongoDB Atlas; the public `/mcp` server named; the cost stat is now the $0.11 cap per photo read, replacing the Opus 5 figure of $0.13 (2026-11-24).
- [x] Every project names the 5.5 model it runs, Folio's and Resume IQ's included (2026-11-24).
- [x] The site's `/resume.pdf` is the new resume. Its project links go to opendoor.jameslittlefield.net and packwright.jameslittlefield.net, which become permanent once the resume is sent (design 3).
- [x] Resume IQ, together with Folio at Folio's launch (James, 2026-11-25): Live demo (resumeiq.jameslittlefield.net) and Code links; "PostgreSQL 15" to 17; the infra line is now "ECS on EC2, SSM Parameter Store"; the per-account limits (10 a day, 50 a month) gave way to the demo guest caps (30 AI calls or $0.15); 826 tests; and the demo-mode note (2026-11-28).
- [x] Folio at its launch, in the same change as Resume IQ's: Live demo (folio.jameslittlefield.net) and Code links; infra line "ECS on EC2"; data line MongoDB Atlas with Chroma in-process (the Qdrant mention is gone); 1,031 tests; and the demo-mode note (2026-11-28).
- [ ] Videos: the Video links stay off until the videos are re-recorded (see James's to-do list).

## James's to-do list (outside the code)

- [x] Check the portfolio AWS key (Phase 0). Done 2026-11-22.
- [ ] MFA everywhere, plus the registrar lock (Phase 0). AWS root, its email and GitHub done 2026-11-22. The rest (the Google account, OpenAI, Voyage, Cloudflare, MongoDB Atlas, and the registrar with its transfer lock) was due before go-live and is still open: finish it before the resume goes out with Resume IQ and Folio.
- [x] Apply for Unsplash production access (Phase 0). Applied 2026-11-21; waiting on review.
- [x] Set the Anthropic organization spend limit (Phase 2). Done 2026-11-23: workspace limits and alerts set, all on global routing; organization limit $200 for November.
- [ ] On 2026-12-01, lower the Anthropic organization limit to $70 (notifications about $50 and $65).
- [ ] Fix the two flaky e2e tests in `my-portfolio` (`section-nav` keyboard focus to the Contact heading; `contact` "a send in flight survives a visit..." element outside the viewport). Each failed a `main` run on 2026-11-23.
- [x] Before each app goes live: move local development to a key in the Anthropic `dev` workspace, then disable the old key in that app's workspace. Packwright and Open Door done 2026-11-24. Resume IQ done 2026-11-25, but late: after it went live and its budget was on. Folio done 2026-11-27, before its budget went on (its OpenAI key moved to a separate project too). Their old local keys are disabled.
- [x] Decide on GuardDuty. Skipped (James, 2026-11-23); see the design's decisions log.
- [ ] Re-record videos after deployment (after Phase 3). This includes Open Door's walkthrough, which still describes the old stale-card behavior.

## Decisions log

Decisions live in the design's sections 7, 8, and 10. Add new ones there, with the date, and add a one-line pointer here.

- 2026-11-19: work order changed to app changes first, AWS second (James). The master plan lives in this repo (James). All four app plans are written up front (James).
- 2026-11-19: shared rule updates from the plan writers: any 429 is unbilled; visitor allowances admit while room is left; each app checks the Turnstile hostname; test secrets are answered locally; budget 0 plus a restart is the clean off switch.
- 2026-11-19: Folio seeds at startup from a free embeddings file. Dependabot: security fixes only for Folio and Packwright. Plans are executed subagent-driven (James).
- 2026-11-19: Packwright allows Turnstile test keys in production only when every hostname is local, and keys its visitor hash with `AUDIT_IP_HASH_KEY` (design section 8).
- 2026-11-20: Resume IQ allows Turnstile test keys in production only when every `ALLOWED_HOSTS` entry is local, the same rule as Packwright (design section 8).
- 2026-11-23: GuardDuty skipped (James); deploy roles trust GitHub's immutable OIDC subject (PR #9) (design section 8).
- 2026-11-22: a compromised deploy of one app is treated as reaching the shared server; every repo's production environment requires James's approval, privileged containers are refused, schedules pin revisions (design section 8).
