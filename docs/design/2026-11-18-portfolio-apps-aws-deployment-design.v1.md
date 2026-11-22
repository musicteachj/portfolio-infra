# Portfolio AI apps on AWS: deployment and cost-safety design

Date: 2026-11-18
Status: draft for James's review. Nothing here is approved until he says so.
Scope: Resume IQ (`smart-resume-builder`), Folio (`brand-content-studio`), Packwright (`packwright`), Open Door (`open-door`), plus the demo links in `my-portfolio` (branch `nuxt-rewrite`).

## 1. Intent

James is on the job market. These four AI projects exist to be seen and tried by recruiters, hiring managers, and engineers. They are portfolio pieces only: no customers, no revenue, no real user data worth keeping.

His resume, sent to many companies, links the portfolio (`jameslittlefield.net`) and links **Open Door and Packwright directly**. So the deployment has to handle many real visitors a day, with links that keep working for the whole search, at a predictable monthly cost. The AI features must never produce a surprise bill.

Success looks like this:
- Anyone with a link can try any app in one click, with no sign-up.
- Every AI call is paid for out of a fixed monthly budget that cannot be exceeded.
- When the budget runs out, visitors still get a good free experience: a video, a sample, or the non-AI parts of the app.
- James finds out about outages and spending from email alerts, not from recruiters.

## 2. Goals, non-goals, anti-goals

**Goals**
- All four apps live on AWS at stable subdomains of `jameslittlefield.net`.
- No visitor accounts anywhere in production.
- A hard AI ceiling of **$50/month across all four apps**, raisable to $100 by changing settings only (no code change).
- Hosting at about **$75/month**: the server and load balancer about $64, plus the fallback page and the firewall about $10.
- Each app's "Live demo" link on the portfolio turns on as that app goes live.

**Non-goals**
- Running these as products: no payments, no retention of visitor data, no email sending.
- High availability across machines or autoscaling.
- A central AI gateway or proxy.
- Downgrading models to save money. Quality is the point of the portfolio.
- Moving the portfolio site off S3 + CloudFront.
- Invite-link "passes" (Version 5 below) and recorded-first replays (Version 4 below). Both are possible later, not now.

**Anti-goals** (any of these is a failure, even if everything technically works)
- A recruiter following a resume link lands on an error page, a login wall, or a dead "budget exceeded" message with nothing else to look at.
- AI spend in a month goes over the set ceiling, or hosting drifts well above the estimate without James noticing.
- One visitor can see or edit another visitor's work.
- Secrets in a repo or an image, or the Chroma server reachable from the internet.
- Keeping things running needs daily manual work.

## 3. Constraints

- **James approves every commit, push, PR, branch merge, and AWS change**, one action at a time. Plans must stop for his OK at each of these.
- **Paid AI runs** (evals, live tests, fixture recordings) need James's OK. This is already a rule in the Open Door and Packwright repos.
- **Writing rules:** American English everywhere, and no em dashes in any copy, docs, comments, or commit text.
- **AWS:** region `us-east-1`. The `jameslittlefield.net` hosted zone is in Route 53. The portfolio site is on S3 + CloudFront and stays there.
- **Resume URLs are permanent once the resume is sent.** If an app is ever retired, its address must still answer, showing the video and case study.
- **The portfolio rewrite launches separately.** It has its own track (`my-portfolio` branch `nuxt-rewrite`, launched by its Phase 6 and 7 plans). `jameslittlefield.net` is still the old Vue site until then. This design assumes the rewrite goes live first. The resume goes out only once the rewrite, Open Door, and Packwright are all live.
- **AWS CLI and CDK** are not installed on James's machine today.
- **Current state of the repos** (from a full read on 2026-11-18):

| | Resume IQ | Folio | Packwright | Open Door |
|---|---|---|---|---|
| Stack | React + Django 5.2, Postgres | React + FastAPI, MongoDB, Chroma server | Vue + Express 5, MongoDB | React + FastAPI, Postgres 16+ with pgvector |
| Container | Dockerfile, one image, port 8000 | Dockerfile, one image, port 8000 | **No Dockerfile yet** | Dockerfile, one image, port 8000, plus setup and cleanup commands |
| Sign-in today | Open email + password sign-up | Shared "Explore as demo" user, owner login | None; live AI behind a shared key | None; Turnstile + 24-hour sandbox |
| AI | Haiku 5.5, Sonnet 5.5 | Sonnet 5.5, OpenAI embeddings | Opus 5.5 vision | Opus 5.5 agent loop, Haiku 5.5 guard, Voyage embeddings |
| Spend guard today | Per user only (10/day, 50/30 days) | 50 actions/day for the shared demo user | 10 reads/day site-wide | Ledger: $1 per sandbox, $3/day site-wide |
| Free path today | none | none | recorded sample reading | 3.5-minute walkthrough video |

## 4. Approaches considered

### Access model (how visitors reach the live AI)

| Option | Summary | Outcome |
|---|---|---|
| Open demo + caps | One click, no sign-up, bot check, budgets, free fallback | **Chosen as the base** |
| Open demo + invite passes | Plus personal links with a reserved budget | Deferred (V5 below) |
| One sign-in for all four (Cognito at the load balancer) | An email code once for all apps | Rejected: a sign-in wall loses most recruiters |
| Access codes only | Public sees videos and samples only | Rejected: loses the "it's real, click it" signal |

Within "open demo + caps", five versions were compared:
- **V1, per-app caps:** each app keeps its own demo style.
- **V2, per-visitor sandboxes everywhere.**
- **V3, a central AI gateway.**
- **V4, recorded-first replays.**
- **V5, two budget lanes.**

**Chosen: V1, borrowing V2's per-visitor privacy where visitor data would otherwise mix** (Resume IQ guests, Folio History). This is my recommendation. James accepted the budget and hosting decisions that build on it; confirming it is part of approving this document.
- V3 was rejected: Open Door's own ledger is better than a generic one, and a proxy risks dropping the beta API features Folio and Open Door use.
- V4 and V5 are deferred.

### Hosting

| Option | Estimate | Outcome |
|---|---|---|
| A. Fargate, standard | about $130/mo | Not chosen |
| B. Fargate, trimmed (Spot for two apps) | about $95/mo | Not chosen |
| **C. One EC2 server, still managed by ECS, behind an ALB** | **about $64/mo** | **Chosen by James** |

Within C:
- **PostgreSQL on the server** (chosen) over RDS (+$14/mo).
- **Keep the ALB** (chosen) over Caddy on the server (about $25/mo less, but each deploy drops the app for 10 to 30 seconds).

## 5. Design

### 5.1 Visitor experience (the same in all four apps)

- **One click from the portfolio's "Live demo" button,** or a resume link, lands in sample data. There is no sign-up, login, or email form anywhere in production.
- **Each app's first screen offers the free path beside "Try it live",** not only after a cap is hit:
  - Open Door: persona cards, plus a visible link to `/walkthrough`.
  - Packwright: the free editor and the sample reading.
  - Resume IQ and Folio: the non-AI features and the seeded examples.
- **Every visitor's work is private to them and temporary:**
  - Private: nobody else can see or change it.
  - Temporary: deleted after 24 hours. The exception is Packwright's saved labels, which already work by private link and expire after 7 days (see 5.3).
- **A bot check (Cloudflare Turnstile)** runs on the one action that starts a demo, or for Packwright, on a live photo read. It runs nowhere else.
- **Wherever a live AI action can be refused, the visitor sees a friendly message pointing at the free alternative, never a raw error.** That covers the app budget, the per-visitor allowance, the per-IP limit, an Anthropic spend-limit or rate-limit error, and a provider outage.

### 5.2 Cost-safety system (outermost layer first)

1. **Prepaid credits with auto-reload off, at every AI provider** (Anthropic, OpenAI for Folio, Voyage for Open Door). The most that can ever be lost is the loaded balance.
2. **One Anthropic workspace per app,** each with its own API key and a **monthly spend limit** with email alerts.
   - Limits sit slightly above each app's in-app budget, so the app's friendly message always triggers first: Open Door $22, Packwright $12, Resume IQ $12, Folio $12.
   - Disabling an app's key is that app's instant off switch.
   - The organization-level limit must allow for James's other API use (for example Open Door eval runs). **[James to set.]**
3. **An in-app monthly dollar budget per app, paced daily:**
   - Budgets: **Open Door $20, Packwright $10, Resume IQ $10, Folio $10** (total $50).
   - Today's allowance = (monthly budget minus spent this month before today) divided by (days left in the month, including today). Quiet days roll forward, and the month can never exceed the budget.
   - **Reserve the worst-case cost before each model call** (input estimate plus full `max_tokens`, at that model's prices). Refuse if the reservation doesn't fit. **Settle to the actual cost from `response.usage` afterward.**
   - Store totals in the app's database, so restarts don't reset them.
   - The reference implementation is Open Door's ledger (`open-door/apps/api/app/ai/budget.py`, `pricing.py`), which already does reserve-then-settle under locks.
   - Budget amounts and model prices are configuration (env vars), so $50 to $100 is a settings change.
4. **Per-visitor allowances**, so one visitor can't strand the next. Proposed defaults, all configurable:
   - Open Door: $0.50 per sandbox, about three full tours (`AI_SANDBOX_BUDGET_USD`).
   - Resume IQ: 10 AI actions per guest (the existing per-user daily cap).
   - Folio: 10 AI actions per visitor session.
   - Packwright: 5 live photo reads per IP per day (the free sample is unlimited).
5. **Bot and abuse friction:**
   - Turnstile on demo start (and on Packwright photo reads).
   - Per-IP limits on starting demos, sized for office networks where a whole hiring team shares one IP: proposed 15 per hour and 50 per day per IP.
   - Every per-IP limit must see the real client IP behind the ALB.
6. **Visibility:**
   - Anthropic workspace alerts at 50% and 80%.
   - An AWS Budgets monthly budget (proposed $90, covering hosting of about $75) with alerts at 80% and 100%.
   - CloudWatch alarms (section 5.5).

Rough per-try costs, for sizing:
- Open Door full guided tour: about $0.17 (measured in the repo).
- Folio session (2 or 3 generations): about $0.10 (estimate).
- Resume IQ session: about $0.07 (estimate).
- Packwright photo read: about $0.04 (estimate).

At $50/month, that's roughly 115 Open Door tours, 250 photo reads, 140 Resume IQ sessions, and 100 Folio sessions a month.

### 5.3 Per-app changes

**Resume IQ** (medium; the biggest change and the main cost hole today)
- **A demo-mode setting** (for example `DEMO_MODE=true`):
  - The server refuses register, login, and password reset.
  - The client hides those screens and links.
  - Email isn't needed in demo mode.
- **"Try the demo":**
  - Takes a Turnstile token and is limited per IP.
  - Creates a throwaway guest user (flagged as a guest, unusable password, no real email) with a sample resume already loaded.
  - Signs the guest in through the existing JWT and refresh-cookie flow.
- **Guest cleanup:** guests are deleted after 24 hours by a scheduled job. Deleting a user already cascades to all their data.
- **The in-app dollar budget** (5.2 item 3) on top of the per-guest cap.
- **Cost leaks to close** (from the 2026-11-18 code read):
  - **A new guest gets a fresh allowance.** This is the same loophole as today's delete-and-re-register, which resets the counters stored on the user row. With guests, it's expected. What bounds it is the per-IP guest-start limit, Turnstile, and the site-wide dollar budget, so the per-guest cap is about fairness, not cost.
  - **Billed failures must count.** Today, refusals, timeouts, and `max_tokens` cut-offs are refunded from the per-user count, but Anthropic still bills them, and only the 20-an-hour burst throttle bounds them (`apps/ai/usage.py`). The per-guest count may keep refunding them (fair to the visitor), but **the dollar ledger settles every billed call**, success or not.
  - **Read token usage.** Usage is logged in characters today, and `resp.usage` is never read (`apps/ai/service.py`). The ledger settles from `resp.usage`.
  - **Reserve for retries and fallback.** Haiku calls retry up to 2 times (3 attempts), and Sonnet's server-side fallback can re-run a refused request on Sonnet 5 within the same call. The reservation covers one request's worst case, including the fallback pass, and each retry counts as its own attempt.
  - **Make the hard-coded caps settings.** The 10-a-day and 50-per-30-days caps are constants in `server/config/settings.py`. Move them to env vars like the rest of the budget.
- **A notice:** "Demo data is deleted after 24 hours. Please don't upload a real resume."
- **What keeps working:** the editor, templates, and export are free and keep working when the AI budget is used up.
- **Admin:** `is_admin` (unlimited AI) is granted in production only if James wants it, for example for recording videos.
- **Kept in the repo:** the full account system stays in the code and tests.

**Folio** (small to medium; the fix is privacy between visitors)
- **The app opens straight into the demo brand.** The login screen and owner login are hidden in production. **There are no owner accounts in production**, since owners have no AI cap.
- **The demo can't be entered with a password:** only the one-click demo start, with Turnstile.
- **Each demo start gets its own visitor session:**
  - History, edits (PATCH), and generated files are scoped to that session.
  - The seeded examples stay visible to everyone, read-only.
  - Session data is deleted after 24 hours.
- **The in-app dollar budget and per-visitor allowance** replace the 50-actions-a-day shared counter. Folio does not read `response.usage` today, so this needs adding.
- **Real client IPs behind the ALB:** uvicorn proxy-header settings, so the slowapi per-IP limits stop collapsing into one bucket.
- **Cost leaks to close** (from the 2026-11-18 code read):
  - **Every model call goes through the ledger,** whatever route it comes from. That includes `POST /exemplars` (a vision call with no rate limit or quota today) and the asset upload and reingest routes (OpenAI embeddings, no rate limit). In production they stay blocked for the demo, and no owner accounts exist, so they're unreachable. Routing them through the ledger anyway means a future owner account can't bypass the budget.
  - **Set explicit client limits.** `AsyncAnthropic` and the OpenAI client are created with no timeout or `max_retries` (SDK defaults: long timeouts, 2 retries). Set explicit values, so one request's worst case is known and can be reserved. Count Folio's server-side fallback (`fallbacks="default"`) in the reservation too.
  - **Charge the per-visitor count after validation.** The shared counter is charged when a request is admitted, before the body is validated, and never refunded (`docs/DECISIONS.md`). Charge the per-visitor count after the request validates. The dollar ledger reserves just before the model call.
  - **Make the health check honest.** `GET /api/health` answers 200 even when MongoDB or Chroma is down (`routes/health.py`). The ALB and the Route 53 fallback check (section 8) both need a non-200 answer when the app can't serve, or the fallback page never appears.
- **Storage:**
  - Chroma runs beside Folio, reachable only by Folio's container, never published to the host or the internet. Chroma 1.5.9 has an unpatched pre-auth RCE.
  - Folio's file storage and Chroma's data live on persistent Docker volumes on the server.
  - The seed runs once as a one-off task against those same volumes.

**Packwright** (small)
- **A Dockerfile** (multi-stage, Node 24; one process serving the API, the SPA, and `/mcp`). Packwright's `docs/DESIGN.md` already sketches it.
- **A public mode** (for example `AUDIT_PUBLIC=true`):
  - Production starts without `AUDIT_API_KEY`.
  - "Read my photo" requires a Turnstile token in place of the shared key.
  - The editor, rules, MCP tools, and the sample stay free.
- **The in-app dollar budget** replaces (or sits beside) the 10-reads-a-day counter. Plus the per-IP photo-read allowance.
- **Production settings:** `TRUST_PROXY_HOPS=1` and `MCP_ALLOWED_HOSTS=packwright.jameslittlefield.net`. Lower `/mcp`'s shared allowance for Anthropic's range to about 1,000 an hour (section 8).
- **Turnstile before the body:** in public mode, check the Turnstile token before the audit route reads its 10 MB body, as the key is checked today (for example, by sending the token in a header).
- **Small fix:** the stale `recordedOn` date in `apps/web/src/audit/sample.ts` (and its test).
- **Saved labels:** keep the current model. Labels already have unguessable link IDs, an edit token, and no listing endpoint, so they're private by link.
  - The problem: the site-wide cap of 200 labels with a 30-day expiry could fill up under resume traffic and leave visitors at a "can't save" dead end.
  - The fix: shorten the expiry to 7 days and raise the cap so it can't realistically fill. The exact number is the builder's call, within Atlas M0's 512 MB, with the existing per-IP create limit kept.
  - If the cap is ever hit anyway, show the friendly message, not an error.
  - This revisits a number from Packwright's security review. The reasoning (bounded storage, per-IP create limits) still holds at the new values.

**Open Door** (small; already the model for the others)
- **No sign-in change.**
- **Configuration:**
  - Raise the per-IP sandbox start limits (`SANDBOX_STARTS_PER_HOUR`, `SANDBOX_STARTS_PER_DAY`) for shared office IPs.
  - Set `AI_SANDBOX_BUDGET_USD` to 0.50.
- **Monthly pacing:** replace the fixed `AI_DAILY_BUDGET_USD` with the monthly budget paced daily (5.2 item 3), using the existing `ai_spend_daily` table.
- **Landing page:** add a visible link to `/walkthrough`.
- **Its existing pre-deploy list:**
  - Schedule the hourly cleanup.
  - Test the real Turnstile keys.
  - Set `FORWARDED_ALLOW_IPS`.
  - Run the setup task (migrations, DB logins, handbook ingest).
  - The encryption keyring: an SSM SecureString is acceptable for a portfolio, and the KMS provider is optional.
  - The machine-readable "AI-generated" mark on answers (EU AI Act Article 50(2)), which Open Door's own `docs/AI-GOVERNANCE.md` and `docs/BACKLOG.md` require before it deploys.
- **The other three apps:** the same mark is out of scope for this deployment. It's an optional follow-up if James wants the apps consistent.
- **Voyage spend** isn't in the ledger. It's cents, covered by a small prepaid balance.

### 5.4 AWS layout (Option C)

- **DNS and front door:**
  - Route 53 records `opendoor.`, `packwright.`, `resumeiq.`, and `folio.jameslittlefield.net` point at one ALB.
  - The ALB uses an ACM certificate for `*.jameslittlefield.net`, HTTP to HTTPS redirect, host-based routing to one target group per app, and an idle timeout of 120 seconds (Open Door's keep-alive is 130 seconds).
- **One EC2 server:**
  - An ECS-optimized Amazon Linux instance, **t3a.medium** (x86, 2 vCPU, 4 GB), 40 GB gp3 disk, with an Elastic IP so the MongoDB Atlas allow-list stays stable.
  - CPU credits in standard mode, for a fixed price.
  - EC2 automatic recovery is on.
  - Daily EBS snapshots through Data Lifecycle Manager, kept for 7 days.
  - No SSH. Access is through SSM Session Manager.
- **ECS:**
  - One cluster, with the instance registered to it.
  - One service per app, desired count 1. Tasks run in bridge mode with dynamic host ports behind the ALB, so deploys start the new copy, wait for health, then stop the old one.
  - Deploy settings allow two copies briefly. Memory reservations must leave room for one extra copy of the largest app during a deploy.
- **PostgreSQL 17 with pgvector:**
  - A container on the server, with data on a persistent volume, reachable only from the app containers, never published to the internet.
  - Two databases: Open Door (with its three logins and row-level security) and Resume IQ.
  - Resume IQ moves from Postgres 15 to 17, which Django 5.2 supports.
- **MongoDB Atlas: reuse James's existing cluster.** It's still running, and the retired apps' databases have already been deleted (confirmed 2026-11-18).
  - **Databases:** one for Packwright and one for Folio. Each app gets its own database user, with read and write access to its own database only.
  - **Clear out the old access before going live:** remove any database users and network-access entries left from the retired apps. A `0.0.0.0/0` entry is common with Fargate's changing IPs. Then allow only the server's Elastic IP, plus James's own IP if he wants console or shell access. Keep TLS on.
  - **Confirmed by James (2026-11-18):** the cluster is the free M0 tier, on AWS us-east-1 (N. Virginia), the same region as the server. So it adds $0 to the cost table, and database calls stay in-region.
  - **Free-tier limits:** 512 MB of storage, plus caps on connections and operations per second. These are ample for demo traffic. The builder sizes Packwright's label cap (5.3) and Folio's data within the storage limit.
- **Secrets:** SSM Parameter Store SecureString, injected through the ECS `secrets` setting. Values are entered by James, never committed.
- **Scheduled jobs:** EventBridge Scheduler runs ECS tasks on the same server: Open Door cleanup (hourly), Resume IQ guest cleanup (hourly), and Folio session cleanup (hourly).
- **One-off tasks:** Open Door setup (migrations, bootstrap logins, handbook ingest), Folio seed, and Django migrations if Resume IQ's entrypoint migration is turned off.
- **Images:** one ECR repository per app, with a lifecycle policy keeping the last 5 images. Images are built for amd64.
- **Deploys:**
  - Each app repo gets a GitHub Actions workflow: on push to `main`, after the existing CI passes, build, push to ECR, register a new task definition, and update the service.
  - Authentication is GitHub OIDC with a per-repo IAM role, scoped to that repo's ECR repository and ECS service. No stored AWS access keys.
- **Networking:**
  - The default VPC, with public subnets and no NAT gateway.
  - The ALB security group allows 80 and 443 from anywhere.
  - The instance security group allows the ECS dynamic port range from the ALB security group only.
- **Infrastructure as code:** AWS CDK (TypeScript) in a new repo (proposed name `portfolio-infra`). James runs `cdk diff` and `cdk deploy` himself. The CDK is split into two parts:
  - **A long-lived part** that survives teardown: the subdomain DNS records, the certificate, and whatever answers a resume link when an app is down or retired (see section 8).
  - **The app part:** the server, ALB, and so on. Tearing this down after the search is one command, and resume links keep answering.

Estimated monthly hosting (us-east-1 published rates; confirm in the AWS pricing calculator):

| Item | Per month |
|---|---|
| EC2 t3a.medium | $27 |
| EBS disk and snapshots | $4 |
| ALB | $18 |
| Public IPv4 (instance + ALB) | $11 |
| Logs, alarms, ECR, DNS | $4 |
| Firewall (WAF), two rules (section 8) | $7 to $8 |
| Fallback page: health checks, S3, CloudFront (section 8) | $2 to $6 |
| **Total** | **about $75** |

Add up to $50 for AI, so **at most about $125 a month**.

### 5.5 Operations

- **Alarms, emailed through SNS:**
  - ALB unhealthy targets per app (5 minutes).
  - ALB 5xx rate.
  - EC2 status check failed.
  - Memory used over 85%, through the CloudWatch agent.
  - Disk used over 80%.
- **Logs:** CloudWatch, kept 14 days.
- **Patching:** apply OS updates monthly, overnight (US Eastern). The reboot takes all four apps down for about 3 minutes. This is a known, accepted trade-off.
- **Upgrade path if memory runs short:** t3a.large (8 GB), one setting, about $27/mo more.
- **Retired apps:** nothing to clean up. James has already removed everything for `barcode-crud` and `employee-management-system` from AWS, including their DNS records (confirmed 2026-11-18). The foundation step builds its own cluster and ALB and reuses nothing from the old setup.

### 5.6 Portfolio changes (`my-portfolio`, `app/data/projects.ts`)

- **Live demo links:** set each project's `links.demo` to `{ url, enabled: true }` when its app is live and checked.
- **Model names:** bring the stack lines up to date (Resume IQ: Haiku 5.5 / Sonnet 5.5; Folio: Sonnet 5.5; Packwright: Opus 5.5). Update infra lines where they now say Fargate (all four run on ECS on EC2).
- **Demo-mode note:** one line in the Resume IQ and Folio case studies saying that account sign-in is built and tested, and that the public demo runs without accounts.

### 5.7 Order of work

Each step ends at something working that James checks before the next starts.

1. **Foundation:**
   - Install the AWS CLI and CDK.
   - The `portfolio-infra` repo: certificate, ALB, cluster, instance, Postgres, alarms, budgets, SSM parameter names, OIDC roles, ECR repos.
   - Outside AWS: Anthropic workspaces and limits, a Cloudflare Turnstile site, Atlas.
2. **Packwright** (on the resume): Dockerfile, public mode, Turnstile, budget, deploy workflow. `dev` merges to `main` with James's OK (`main` is 390 commits behind).
3. **Open Door** (on the resume): pacing, limits, the landing link, the pre-deploy list, deploy workflow, setup task.
4. **Resume IQ:** demo mode, guest flow, budget, cleanup, deploy workflow.
5. **Folio:** visitor sessions, budget, proxy headers, Chroma beside the app, seed, deploy workflow. `dev` merges to `main` with James's OK (`main` holds only the Phase 0 scaffold).
6. **Portfolio:** after the Nuxt rewrite has launched on its own track, enable each Live demo link as its app goes live, and update the copy. The resume goes out once the rewrite, Open Door, and Packwright are live.

## 6. Left to the builder

- How each stack implements the dollar ledger, pacing, Turnstile checks, guest and visitor sessions, and cleanup jobs, following Open Door's ledger as the pattern.
- Exact memory reservations and limits per task, and Postgres memory settings, within the 4 GB server.
- The CDK project structure, and how the CDK-owned services and CI-registered task definitions avoid fighting each other.
- The Packwright Dockerfile, and how each app's existing CI gates the deploy job.
- How each app trusts the ALB's forwarded client IP in bridge mode on EC2.
- Whether Open Door needs TLS for its database connection on the local Docker network, and how to satisfy that if it does.
- Wording of the friendly budget messages and the demo notices, following the writing rules.

## 7. Calls I made (for James to check)

1. Access model V1 with V2's per-visitor privacy, and no accounts in production.
2. Subdomains: `opendoor.`, `packwright.`, `resumeiq.`, `folio.` (permanent once on the resume). Resume IQ's own docs had planned `resume.`; I chose `resumeiq.` so it isn't confused with James's resume PDF.
3. Budget split $20 / $10 / $10 / $10, with Anthropic limits $2 above each, and the per-visitor and per-IP defaults in 5.2.
4. Dollar ledgers with monthly pacing in every app, modeled on Open Door's.
5. t3a.medium (x86) over the ARM t4g.medium, to avoid building ARM images (about $3/mo more). An Elastic IP for a stable Atlas allow-list.
6. AWS CDK in a new `portfolio-infra` repo, applied by James.
7. Cloudflare Turnstile for all four, since Open Door already uses it.
8. This document lives in `github_things/docs/` (outside every repo) until `portfolio-infra` exists.
9. **Packwright saved labels:** they keep their private-link model. The expiry shortens to 7 days and the cap rises, so the store can't fill under resume traffic.
10. **EU AI Act marking:** it ships in Open Door, as its own docs require. It's out of scope for the other three for now.
11. (Withdrawn: the old `barcode.` and `employees.` records are already deleted, by James's choice.)
12. **CDK split:** DNS, the certificate, and the fallback live in a long-lived part that survives teardown.
13. **Packwright `/mcp`:** the shared allowance for Anthropic's range drops from 5,000 to about 1,000 tool calls an hour, because the server is shared.
14. **Firewall thresholds:** about 2,000 general requests and about 100 on expensive paths, each per 5 minutes per IP.

## 8. Decisions from the review round

### Outages and retirement: a fallback page (James, 2026-11-18)

- **What it does:** a Route 53 health check watches each app's subdomain through the ALB. If an app stays unhealthy for about 1 to 2 minutes, its DNS record fails over to a static fallback page. When the app recovers, the record fails back.
- **The fallback page:** S3 plus CloudFront, using the same `*.jameslittlefield.net` certificate from ACM in us-east-1. There's one page per app: "Back shortly", with links to the app's video (where one exists), its case study on the portfolio, and the other apps.
- **What it covers:** the overnight reboot (mostly), crashes, failed deploys, and a dead server. Very short blips can still show the ALB's plain 503. That's accepted.
- **Retirement:** when an app is retired, its record points at the fallback permanently. The DNS records, health checks, and fallback live in the long-lived CDK part, which survives teardown.
- **Cost:** about $2 to $6 a month, depending on whether the health checks use HTTPS. The builder can keep them basic by giving the ALB's HTTP listener a `/health` path rule that isn't redirected.

### Firewall: AWS WAF with two rules (James, 2026-11-18)

This carries forward Packwright's 2026-10-11 decision (`packwright/docs/DESIGN.md`, "Edge-level limits") and widens it to all four hosts, because they now share one server.

- **Where it sits:** one web ACL on the shared ALB, which stops floods before they reach the server.
  - The server's burstable CPU runs in fixed-price mode, so a sustained flood would slow all four apps rather than add charges.
- **General rule:** a per-IP rate limit across all hosts, roughly 2,000 requests per 5 minutes. That's generous because a page load is dozens of requests and a hiring team can share one office IP.
- **Expensive-paths rule:** a tighter per-IP limit, roughly 100 per 5 minutes, scoped to the routes that do real work:
  - AI actions in all four apps (Open Door turns, Resume IQ `/api/ai/*`, Folio generate and template routes)
  - Packwright's `/api/audit/*` and exports
  - `/mcp`
- **Anthropic's range:** traffic from Anthropic's IP range (`160.79.104.0/21`, which Packwright's `/mcp` code already recognizes) gets its own higher allowance, so claude.ai connector users aren't blocked together.
- **Left to the builder:** exact thresholds and windows, and the block duration.
- **What WAF doesn't do:** it doesn't limit AI spend (the budgets do), and it doesn't stop slow traffic spread across many IPs (Turnstile and the per-visitor limits do).
- **Packwright's MCP server isn't an AI-cost risk.** Its four tools run the rule engine only and save nothing. On the shared server, its shared allowance for Anthropic's range drops from 5,000 to about 1,000 tool calls an hour. The per-client 60 an hour stays.
- **Cost:** about $7 to $8 a month ($5 web ACL, $1 per rule, $0.60 per million requests).
