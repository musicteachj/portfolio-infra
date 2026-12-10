# Portfolio AI apps on AWS: deployment and cost-safety design

Date: 2026-11-18
Status: draft v2.1 for James's review. It was revised after a full five-reviewer pass (section 9), then given a security section (5.10, 2026-11-19). Nothing here is approved until he says so. The previous version is kept beside this file as `...-design.v1.md`.
Scope: Resume IQ (`smart-resume-builder`), Folio (`brand-content-studio`), Packwright (`packwright`), Open Door (`open-door`), plus the demo links in `my-portfolio` (branch `nuxt-rewrite`).

## 1. Intent

James is on the job market. These four AI projects exist to be seen and tried by recruiters, hiring managers, and engineers. They are portfolio pieces only: no customers, no revenue, no real user data worth keeping.

His resume goes to many companies. It links the portfolio (`jameslittlefield.net`) and links **Open Door and Packwright directly**. So the deployment has to handle many real visitors a day, with links that keep working for the whole search, at a predictable monthly cost. The AI features must never produce a surprise bill.

Success looks like this:
- Anyone with a link can try any app in one click, with no sign-up.
- Every AI call is paid for out of a fixed monthly budget.
- When the budget is used up, visitors still get a good free experience: a video, a sample, ready-made examples, or the non-AI parts of the app.
- James finds out about outages and spending from email alerts, not from recruiters.

## 2. Goals, non-goals, anti-goals

**Goals**
- All four apps live on AWS at stable subdomains of `jameslittlefield.net`.
- No visitor accounts anywhere in production.
- **AI spend capped at $50/month across all four apps**, enforced by the apps. Anthropic's per-app workspace limits ($58 in total) are the hard backstop. Raising the cap to $100 is a settings change.
- Hosting at about **$72/month** (section 5.6).
- Each app's "Live demo" link on the portfolio turns on as that app goes live.

**Non-goals**
- Running these as products: no payments, no retention of visitor data, no email sending.
- High availability across machines, or autoscaling.
- A central AI gateway or proxy.
- Downgrading models to save money. Quality is the point of the portfolio.
- Moving the portfolio site off S3 + CloudFront.
- Invite-link "passes" and recorded-first replays. Both are possible later, not now.

**Anti-goals** (each is a failure, even if everything technically works)
- A recruiter following a resume link lands on an error page, a login wall, or a dead "budget exceeded" message with nothing else to look at.
- AI spend goes over the set ceiling, or hosting drifts well above the estimate without James noticing.
- One visitor can see or edit another visitor's work.
- Secrets in a repo or an image. The Chroma server reachable by anything other than Folio.
- A routine deploy or infrastructure change destroys data.
- Keeping things running needs daily manual work.

## 3. Constraints

- **James approves each of these, one action at a time:**
  - every commit, push, PR, and branch merge
  - every AWS change
  - every paid AI run (evals, live tests, fixture recordings, seeds that call a paid API)

  Plans stop for his OK at each one.
- **Paid runs never use a production workspace key.** They run on a separate Anthropic "dev" workspace with its own limit (5.2).
- **Writing rules:** American English everywhere, and no em dashes in any copy, docs, comments, or commit text. That includes new visitor-facing text in all four apps.
- **AWS:** region `us-east-1`. The `jameslittlefield.net` hosted zone is in Route 53. The portfolio site is on S3 + CloudFront and stays there. The retired apps (`barcode-crud`, `employee-management-system`) are fully removed from AWS, DNS included (James, 2026-11-18). Nothing old is reused.
- **MongoDB Atlas:** James's existing cluster: free M0 tier, on AWS us-east-1. The retired apps' databases are already deleted (confirmed 2026-11-18).
- **Resume URLs are permanent once the resume is sent.** If an app is ever retired, its address must still answer, showing the video and case study.
- **The portfolio rewrite launches separately,** on its own track (`my-portfolio` branch `nuxt-rewrite`, its Phase 6 and 7 plans). The resume goes out only once the rewrite, Open Door, and Packwright are all live and have passed their go-live checks (5.9).
- **AWS CLI and CDK** are not installed on James's machine today.
- **Branch state** (checked 2026-11-18). Every deploy runs from `main`, so each app needs a release merge with James's OK:

| App | What `main` holds | Release step |
|---|---|---|
| Resume IQ | One commit with one file. No app, no Dockerfile, no CI. | Merge `readme-and-0-16-0` into `dev`, then `dev` into `main` |
| Folio | The Phase 0 scaffold | Fast-forward `main` to `origin/dev` (220 commits; local `dev` is stale) |
| Packwright | 390 commits behind `dev` | Fast-forward `main` to `dev` |
| Open Door | `origin/main` lacks only PR #129 (docs and tests); local `main` is stale | Release PR per its CLAUDE.md. Its paid live eval is waived for this launch (5.9) |

## 4. Approaches considered

**Access model:** "open demo + caps" was chosen over three alternatives:
- invite passes (deferred)
- one sign-in for all apps through Cognito (rejected: a sign-in wall)
- access codes only (rejected: loses the "it's real" signal)

Within it, the chosen version is per-app caps, borrowing per-visitor privacy where visitor data would otherwise mix. A central AI gateway was rejected, and recorded-first replays and two-lane budgets were deferred. This was my recommendation; approving this document confirms it.

**Hosting:** James chose **one EC2 server, still managed by ECS, behind an ALB** (about $72/mo). The alternatives were standard Fargate (about $130) and trimmed Fargate (about $95). Within that choice:
- PostgreSQL runs on the server, not RDS (James).
- The ALB is kept rather than Caddy (James).
- A fallback page covers outages (James).
- A firewall with rate rules stays (James).

## 5. Design

### 5.1 Visitor experience (the same in all four apps)

- **One click into sample data.** From the portfolio's "Live demo" button, or a resume link, visitors land straight in sample data. There's no sign-up, login, or email form anywhere in production.
- **A free path on every app's first screen,** right beside "Try it live". It must not depend on starting a demo or passing the bot check:
  - Open Door: the walkthrough video (already linked from its landing page).
  - Packwright: the free editor and the recorded sample reading (add a landing link to them).
  - Resume IQ: screenshots on the landing page, shown without starting a guest.
  - Folio: ready-made example generations, seeded from fixtures with no model calls, plus screenshots.
  - **Videos wait until after deployment** (James, 2026-11-18). Launch uses existing assets only: Open Door's current walkthrough, Packwright's sample, and screenshots. New or re-recorded videos come later.
- **Every visitor's work is private and temporary:**
  - Private: nobody else can see or change it.
  - Temporary: removed from the app after 24 hours. Packwright's saved labels are the exception: they work by private link and expire after 7 days.
  - Privacy pages say so plainly: daily server backups keep copies for up to 7 days, and server logs (which include IP addresses) are kept 14 days.
- **A bot check (Cloudflare Turnstile)** runs on the one action that starts a demo (for Packwright, a live photo read), and nowhere else.
- **Wherever a live AI action can be refused, the visitor sees a friendly message pointing at the free path, never a raw error.** That covers the app budget, the visitor's allowance, the per-IP limit, an Anthropic or OpenAI limit or credit error, and a provider outage.
- **Apps say up front when the day's live budget is used,** through a public status flag, before asking for the bot check or starting a demo.

### 5.2 Cost-safety system

**Layer 1: provider backstops**
- **Anthropic:** one workspace per app, each with its own API key and a monthly spend limit:

  | Workspace | Monthly limit |
  |---|---|
  | Open Door | $22 |
  | Packwright | $12 |
  | Resume IQ | $12 |
  | Folio | $12 |

  - Each limit sits $2 above the app's own budget, so the app's friendly message triggers first.
  - Most Anthropic can bill these four workspaces in a month: $58.
  - Alerts are set in dollars: for example $10 and $18 for Open Door, and $5 and $9 for the others.
  - Prepaid credits with auto-reload off. Credits expire after one year.
  - A fifth **"dev" workspace**, with its own limit, carries every paid eval, recording, and test. The Default workspace can't have a spend limit, so it's not used for app or eval keys.
  - The organization limit covers all of these. **[James sets it.]**
  - Disabling an app's key or archiving its workspace is that app's off switch.
- **OpenAI (Folio's embeddings):** prepaid balance with auto-recharge off, plus a project hard limit. At zero balance it returns 429 `credit_balance_exhausted`, which Folio maps to its friendly message.
- **Voyage (Open Door's query embeddings):** billed to a card after use, and has no documented spend cap. The first 200M tokens of voyage-4 are free, and Open Door's use is tiny (one short query per handbook search). Accepted risk. If the key is ever removed, Open Door falls back to full-text search on its own.

**Layer 2: in-app monthly budget, paced daily**
- **Budgets:** Open Door $20, Packwright $10, Resume IQ $10, Folio $10 (all env settings).
- **Months and days are UTC,** matching Anthropic. Visitor-facing copy avoids naming a reset time, or says "evening, US Eastern".
- **Today's allowance:**

  ```
  allowance = min(left this month, max(3 x (left this month / days left including today), floor))
  ```

  - Floors are sized for a few calls running at once: Open Door $1.00, the others $0.50.
  - A quiet stretch saves room for busy days, and a busy day can spend up to three times its even share.
  - The month can never go over its budget. A month that's busy every day runs out early, and the free path covers the rest.
- **Reserve before every model attempt:**
  - Reserve the worst case: input (counted with the free `count_tokens` endpoint, or a safe bound) plus the full `max_tokens`, at the prices of the model that might serve it, including any fallback model.
  - Refuse cleanly if the reservation doesn't fit.
  - SDK automatic retries are off (`max_retries=0`). Any retry happens in app code, under its own reservation.
- **Settle after every attempt:**
  - Use the sum of `usage.iterations` when a server-side fallback ran, and `usage` otherwise. Price by the model that actually served.
  - Settle inside the call wrapper, before raising on a refusal, a `max_tokens` cut-off, or an unreadable reply. All of those are billed.
  - On a timeout, connection error, or unknown outcome, keep the full reservation.
  - Settle known-unbilled failures to $0. These requests are rejected before any work is done:
    - 401, 403, 402
    - a 400 workspace or organization usage-limit error, or a 400 saying the credit balance is too low
    - **any 429**, the plain rate limit included (updated 2026-11-19; the spend-cap code `enforced_spend_limit_reached` still picks the friendly message)
    - a 529 or overloaded error before any output

    Every other error keeps its reservation, to be safe.
  - A sweeper converts reservations older than about 10 minutes into charges at the reserved amount. These come from containers killed mid-call.
- **Storage:**
  - The ledger lives in its own table or collection: not tied to user rows (guest cleanup must not erase spend) and not in a cache.
  - Store whole micro-dollars, updated atomically. Reserve and settle are short conditional updates, never a lock held across the model call.
  - Open Door's `budget.py` and `pricing.py` are the reference for the pattern.
- **Prices:** Model prices are app config or constants, and must match Anthropic's list:
  - Opus 5.5: $4 / $20 per million input/output tokens, cache read $0.20.
  - Sonnet 5.5: $2 / $10, cache read $0.10.
  - Haiku 5.5: $0.10 / $0.50.
  - Opus 5 and 4.8 (fallbacks): $5 / $25.

**Layer 3: per-visitor allowances** (in dollars, counting billed failures; all configurable)

| App | Allowance | About |
|---|---|---|
| Open Door | $0.50 per sandbox | One full tour plus several follow-up questions. A question needs about $0.21 of room to start. |
| Resume IQ | $0.15 per guest, for the guest's lifetime (not daily) | About 3 to 5 Sonnet actions at typical cost, plus Haiku edits |
| Folio | $0.15 per visitor session | About 3 generations at typical cost |
| Packwright | 5 live photo reads per IP per day | Stored in the database. The sample is free and unlimited. |

**How the visitor allowance is checked** (added 2026-11-19, from the plans): a call is admitted while the visitor has any allowance left, counted at the cost that actually settled. So one call can take a visitor past their allowance, by at most that one call. One worst-case Sonnet call reserves about $0.35, more than the whole $0.15, so a stricter check would block every Resume IQ tailor or import. The site-wide budget still reserves the full worst case for every call, so total spend stays capped.

**Layer 4: bot and abuse friction**
- Turnstile on demo start and on Packwright photo reads.
- Per-IP limits on starting demos: about 15 per hour and 50 per day. They're sized for office networks where a whole hiring team shares one IP.
- Every per-IP limit uses the real client IP behind the ALB (5.3).
- AWS WAF in front of everything (5.5).

**Layer 5: visibility**
- Anthropic workspace alerts.
- AWS Budgets: a forecast alert above about $95 a month, so it doesn't fire on the normal baseline.
- CloudWatch alarms (5.7).

**What $50 buys (typical costs):**

| App | Typical cost | Per month |
|---|---|---|
| Open Door | about $0.17 per full tour | about 115 tours |
| Packwright | about $0.04 per photo read | about 250 reads |
| Resume IQ | about $0.07 per session | about 140 sessions |
| Folio | about $0.10 per session | about 100 sessions |

On a busy day, most visitors will see the free path once the day's allowance is used. Raising the cap to $100 doubles all of these.

### 5.3 What every app must do

- **Keep-alive above the ALB's 120 s idle timeout,** or visitors get random 502s:
  - Folio: uvicorn `--timeout-keep-alive 130`.
  - Packwright: Node `keepAliveTimeout` 130000, with `headersTimeout` set higher.
  - Open Door (130) and Resume IQ (gunicorn 185) are already right.
- **Real client IPs:**
  - Trust only the ALB, as the VPC CIDR. Never `*`, which lets a visitor forge the leftmost `X-Forwarded-For` entry.
  - Folio must upgrade uvicorn (0.24 can't trust a CIDR).
  - Open Door sets `FORWARDED_ALLOW_IPS` to the CIDR.
  - Packwright requires `TRUST_PROXY_HOPS=1` in public mode.
  - Resume IQ already uses `NUM_PROXIES=1`.
- **Two health checks:**
  - A **shallow liveness** path for the ALB target group and the ECS container check. It never touches a database, so a database blip doesn't make ECS replace healthy tasks in a loop.
  - A **deep readiness** path, used for post-deploy smoke tests. It checks the database with short timeouts and answers 503 on failure.
  - Paths:

    | App | Liveness | Readiness |
    |---|---|---|
    | Open Door | `/api/v1/health/live` | `/api/v1/health` |
    | Resume IQ | `/health` | new `/health/ready` |
    | Folio | new `/api/health/live` | `/api/health`, fixed to return 503 with timeouts |
    | Packwright | new liveness path | `/health` |

  - No check may point at a path the SPA catch-all answers 200.
- **Turnstile:**
  - CSP allows `https://challenges.cloudflare.com` in `script-src` and `frame-src`. Resume IQ, Folio, and Packwright need this; Open Door already has it.
  - The site key comes from the server at runtime, not baked into the build.
  - The server checks each token with siteverify, including hostname and action, and fails closed.
  - **Each app checks the token's hostname against its own host** (added 2026-11-19). All four apps share one Turnstile site, so without this a token minted on one app could be replayed on another. Each app uses its natural setting:
    - Packwright: `TURNSTILE_HOSTNAMES`
    - Resume IQ: `ALLOWED_HOSTS`
    - Folio and Open Door: `APP_ORIGIN`
  - **Cloudflare's test secrets are answered locally** (dev and tests), as Open Door already does. Their real siteverify answers report hostname `example.com` and no action, so they would always fail the check. Production refuses the test keys.
- **Friendly errors:** map every provider limit, credit, and outage error (5.2, layer 2) to the friendly message. Map nothing to "your photo may be unreadable" or "try again in a moment".
- **Container settings:**

  | Setting | Value |
  |---|---|
  | Non-root user | yes |
  | `.dockerignore` excludes `.env` files | yes |
  | `stopTimeout` | at least 30 s (Resume IQ: 120) |
  | Memory | a reservation and a hard limit per container (5.5) |
  | Database connection pools | small: Mongo `maxPoolSize` about 10; Django `CONN_MAX_AGE` 60 or less |

- **Copy fixes:** update the Privacy and Terms pages, link-preview tags, and any developer-facing error text to match demo mode.

### 5.4 Per-app changes

**Packwright** (medium)
- **Build:**
  - Add a `.dockerignore` excluding `**/.env*` (keep `.env.example`), `node_modules`, `dist`, `coverage`, `test-results`, `.git`, `label.pdf`, and `Cd-response`. **Without it, the local `.env` with a real Anthropic key would be copied into the image.**
  - **The Dockerfile:**
    - Node 24 (with npm 11).
    - Copy the root and workspace manifests, then run `npm ci` with `MONGOMS_DISABLE_POSTINSTALL=1`.
    - Run the root `npm run build`, then `npm prune --omit=dev`.
    - Ship `node_modules` plus `apps/api/dist` with the layout intact. The bundle imports express, mongoose, pdfkit, and others at runtime.
    - Set `NODE_ENV=production`, run as `USER node`, and start with `node apps/api/dist/server.js`.
- **Public mode** (`AUDIT_PUBLIC=true`):
  - Production starts without `AUDIT_API_KEY` but requires the full public config: Turnstile keys, budget settings, and `TRUST_PROXY_HOPS`.
  - A Turnstile token, sent in a header, is checked before the 10 MB body is read.
  - The per-IP daily allowance is stored in Mongo and charged after validation.
  - Remove the key UI and the stored `packwright.auditKey`.
  - **This reverses James's 2026-10-18 choice of a shared key over per-IP shares** (see the security review). **James confirmed the reversal on 2026-11-18.** Draining the budget is now accepted as an availability outcome, bounded in dollars, with the sample as the fallback. Record it in Packwright's `DESIGN.md` and the security review.
- **Budget:**
  - `extract` returns usage, and its errors carry usage.
  - `maxRetries: 0`. The timeout drops to about 60 s, below the ALB's 120 s. An AbortSignal stops the call when the visitor leaves.
  - Worst case is about $0.11 per read.
- **Audit page:**
  - `/api/audit/status` returns `{available, reason, siteKey}`.
  - The page hides Turnstile when no read is possible and points at "Try the sample label".
  - "Read this label" is disabled while the sample's own reading is on screen.
- **Saved labels:**
  - Expiry drops to 7 days. Set this before the first production connection, since Mongoose keeps an existing 30-day index.
  - The cap rises to about 1,000, and the per-label body limit drops to about 64 KB. Worst case is then about 64 MB of the M0 cluster's 512 MB, which it shares with Folio.
  - Update the "30 days" and "200" text in `LabelsView.vue` and the e2e spec, and `DESIGN.md`.
- **Startup checks:**
  - Require a database name in `MONGODB_URI` (or pass `dbName`).
  - Refuse to start in production without the built web app.
- **MCP:**
  - Make the shared allowance for Anthropic's range a setting (today it's a code constant), and set it to about 1,000 calls an hour.
    - Trade-off: it bounds CPU on the shared server (about 0.2 vCPU at worst), but someone could use up the claude.ai connector allowance five times faster.
  - Recognize both Anthropic ranges, `160.79.104.0/21` and `153.61.208.0/20`.
  - Set `MCP_ALLOWED_HOSTS`. Hand-test the claude.ai connector, and set `MCP_ALLOWED_ORIGINS` if needed.
- **Small fixes:**
  - The stale `recordedOn` date (`sample.ts:45`, and the test at `AuditView.test.ts:769`).
  - `WHAT_IS_NOT_CHECKED_URL` points at `dev`.
  - Update the README and `USE-FROM-YOUR-AI.md` with the live address.
  - Add link-preview tags.
  - Hide `/design` in production.
  - Optionally, replace em dashes in visitor-facing text.

**Open Door** (medium)
- **Budget:**
  - Add the monthly budget with pacing (5.2) under the existing day lock, using `ai_spend_daily`. Keep `AI_DAILY_BUDGET_USD` as an optional hard daily ceiling, because the paid local runs use it.
  - Amend ADR 0011.
  - Settle known-unbilled failures to $0.
- **Errors:** classify the 400 workspace-limit error, the 402 billing error, and the 429 `enforced_spend_limit_reached` as spend-limit errors. Link the walkthrough on spend-limit and model-unavailable messages. This is a text change that needs James's approval and a new hash.
- **Limits:**
  - `AI_SANDBOX_BUDGET_USD=0.50`.
  - Raise `SANDBOX_STARTS_PER_HOUR` and `SANDBOX_STARTS_PER_DAY` (config only), and check `SANDBOX_STARTS_DAILY_TOTAL` against them.
- **Public budget flag:** a cached flag, so the landing page can swap the tour button for the walkthrough when the day's budget is used.
- **Ship the stale-card fix before launch, with no paid runs** (James, 2026-11-18). The fix is `open-door-patches/stale-card-recap.patch`.
  - Today, live tours say Priya's request is approved before Marcus approves it. The recorded walkthrough says the same.
  - The patch bumps the prompt version. Open Door's own rules then call for a full paid eval run and a re-recorded walkthrough. **James waived both for this launch.**
  - Record the waiver in the CHANGELOG and the Phase 9 ADR: no eval run for prompt version 2026-11.5 before launch, and a re-record after deployment.
  - CI's offline eval replays may depend on the prompt version. If they do, the builder finds a no-cost path (for example, the repo's own process for marking fixtures stale) or comes back to James. No paid re-recording.
  - The walkthrough video stays as it is until after deployment.
- **EU AI Act Article 50(2):** add the machine-readable "AI-generated" mark, as its docs require. This means an API schema change, OpenAPI regeneration, and an ADR.
- **Tasks:**
  - The image's entrypoint ignores the command ECS passes in, so each job gets its own task definition, overriding `entryPoint`.
  - Cleanup task: `["python","-m","app.jobs.cleanup"]`, with only `CLEANUP_DATABASE_URL`.
  - Setup task (migrations, logins, handbook ingest): `["sh","-c", ...]`, with `APP_ENV`, an https `APP_ORIGIN`, and the three database URLs.
- **Production settings:**
  - Real Turnstile keys, the IP-hash key, `FORWARDED_ALLOW_IPS` as the VPC CIDR, and an https `APP_ORIGIN`.
  - The keyring comes from an SSM SecureString. ADR 0015 says production refuses `local`, so amend it to allow this for the portfolio deployment.
  - The database needs no TLS on the local Docker network. Close BACKLOG items 503 to 504 with that reasoning.
- **Docs:** one Phase 9 ADR and doc updates covering the decisions that change here: Fargate, task count and size, managed Postgres, per-task egress limits, the data inventory (14-day logs with IPs, 7-day snapshots), and the full BACKLOG pre-deploy list (lines 467 to 566).
- **Fallback copy of the video:** keep a copy on the fallback page's S3 bucket. Linking to `/walkthrough` during an outage would loop back to the fallback page.

**Resume IQ** (medium to large)
- **Demo mode** (`DEMO_MODE=true`, served to the SPA at runtime):
  - **Return 404:** `register`, `login`, `password-reset`, `password-reset/confirm`, and the API schema and Swagger pages.
  - **`delete-account`:** becomes a password-free "end my demo now".
  - **Keep:** `refresh`, `logout`, `me`. Django admin stays off.
  - **Client:**
    - Remove the login, register, and forgot-password routes.
    - Send the protected-route redirect to the landing page.
    - Rewrite the landing calls to action.
    - Show "Demo guest" instead of the synthetic email.
    - Warn that signing out ends the demo.
- **Guests:**
  - "Try the demo" requires a Turnstile token and is limited per IP. It creates a guest with a unique synthetic email, an unusable password, and a sample resume.
  - The guest's refresh token lives as long as the guest.
  - Add a short reuse grace window, so a second tab doesn't sign the guest out for good.
  - When a guest has expired, refresh returns 401, not a 500 (catch `DoesNotExist`), and the app shows "your demo ended, start a new one".
- **Caps:**
  - Per guest: about 20 resumes and size limits.
  - Site-wide: a cap on live guests. Without it, one guest can fill the shared disk.
- **Budget:**
  - Everything goes through `service._call`, which settles inside the call before raising.
  - Haiku `max_retries=0`.
  - The fallback entry gets its own `max_tokens`.
  - Keep `parse-resume` at 12,000 `max_tokens` for launch. Lowering it would need paid measurement, which James ruled out before launch. Burst pacing and the floor already make room for its reservation.
  - The per-guest count may keep refunding billed failures, but the dollar ledger never does.
  - The dollar budget applies to admins and DEBUG too.
  - Make the server-side fallback beta a setting that can be turned off.
- **Admin:** no admin path in production. The per-guest and site budgets are enough, and James records videos locally.
- **Health and migrations:**
  - Add `/health/ready` with `SELECT 1`.
  - Set `RUN_MIGRATIONS=0` on scheduled and one-off tasks. The deploy runs migrations once, as a one-off task, before updating the service.
  - Migrations must be backward compatible during the two-copy overlap.
- **Small items:**
  - Run SimpleJWT `flushexpiredtokens` on the cleanup schedule.
  - Gunicorn `--max-requests` with jitter.
  - Fix the stale `resume.` references (`og:url`, `ci.yml`, tests, `CLAUDE.md`).
  - Move CI and compose to Postgres 17.
  - Update the Privacy and Terms pages.
  - Map credit and limit errors to the friendly message.

**Folio** (medium)
- **Upgrade uvicorn** so `FORWARDED_ALLOW_IPS` can be the VPC CIDR, and add `--timeout-keep-alive 130`.
- **Chroma moves in-process** (`chromadb.PersistentClient`; the package is already installed). There's no Chroma server, so no network listener, and the pre-auth RCE has nothing to reach. Folio's service then deploys stop-then-start (a short blip on each deploy), because two copies can't share the data directory.
- **Visitor sessions:**
  - The demo start requires Turnstile and creates a session ID. The JWT carries the session ID, and the server checks it on every request.
  - Scope list, count, get, PATCH, DELETE, and document download to the session.
  - Seeded examples are readable by all, but can't be edited or deleted.
  - Keep `is_demo`, which both the write block and the quota rely on.
  - Cleanup deletes files before records.
  - Tokens last as long as the 24-hour session, with a "your demo ended, start again" path.
- **Close or limit:**
  - Close `/api/auth/login` in production.
  - The demo user gets an unusable password.
  - Block `brand/extract` for the demo, or budget it.
  - Add a per-IP limit and caching on Unsplash search.
  - **Apply for Unsplash production access.** The demo tier allows about 50 requests an hour. **[James's action.]**
- **Budget:**
  - Reserve the whole action, both calls, before the streaming response starts, so a refusal is a normal 429.
  - Settle each call from `usage`, in a `finally` block shielded from cancellation. If the visitor disconnects, settle at the reserved amount.
  - **Turn off server-side fallbacks** for Folio. A refusal is implausible for marketing copy, it halves the reservation, and it avoids a mid-stream fallback garbling a saved post.
  - Set explicit timeouts and `max_retries=0` on one shared client. Folio's plan proposes structured calls 60 s, streams 30 s between chunks and 90 s in total, embeddings 10 s, Turnstile 5 s, all as settings. "Under 30 s" would cut off valid 4,000-token replies.
  - Every model or embedding call goes through the ledger, including routes the demo can't reach. Worst case is about $0.11 per action.
- **Streaming:** send SSE heartbeats about every 10 s. Today the client gives up after 30 s of silence while the server keeps paying.
- **Free path:** seed read-only example generations from checked-in fixtures, with no model calls: a text post, a card, a post pack, and a document with rendered files.
- **Seed:**
  - Make it self-healing: check the Chroma collection count and that the files exist, and repair anything missing.
  - **Decided (James, 2026-11-19), from Folio's plan:**
    - The seed runs inside the app process at startup (`SEED_ON_STARTUP=true`), not through ECS Exec. ECS Exec would open the in-process Chroma from a second process, which 5.5 forbids.
    - Corpus embeddings come from a checked-in fixture, exported for free from the local Chroma data. That makes the production seed cost $0.
    - If the export is incomplete, one tiny paid rebuild (under $0.001) needs his OK.
  - Otherwise, it needs `OPENAI_API_KEY` and `JWT_SECRET_KEY`, and a real embedding run is a paid run.
  - Start the production database empty.
- **Small items:**
  - `DATABASE_NAME` set to a Folio-specific name, and Mongo `maxPoolSize` about 10.
  - Map OpenAI failures to the friendly message.
  - Replace the developer-facing error text.
  - Mark `docs/PLAN.md` and `docs/aws_infrastructure_plan.md` as superseded.

### 5.5 AWS layout (Option C)

- **Server:**
  - A standalone EC2 instance (`ec2.Instance`, not an Auto Scaling group, so automatic recovery works). It's ECS-optimized Amazon Linux 2023 and joins the cluster through user data.
  - **t3a.medium** (x86, 2 vCPU, 4 GB), with the **AMI pinned**, so a CDK deploy never replaces the instance by surprise.
  - **CPU credits set to standard explicitly** (t3a defaults to unlimited). It gets no launch credits, so first boot is slow.
  - Elastic IP associated in CDK. 2 GB swap. IMDSv2 required with hop limit 1, plus an iptables rule blocking containers from the metadata address. No SSH: access is through SSM Session Manager.
- **Disks:**
  - Root: 30 GB gp3, for images.
  - **Data volume: a separate 20 GB gp3, kept on teardown (`RETAIN`) and mounted at `/data`.** It holds PostgreSQL, Folio's files, and Chroma's data.
  - Data Lifecycle Manager snapshots the data volume daily and keeps 7.
  - A written restore runbook.
- **ECS:**
  - One cluster. Tasks run in bridge mode with dynamic host ports. The instance security group allows 32768 to 65535 from the ALB security group only.
  - **App services** (Open Door, Packwright, Resume IQ):
    - Rolling deploys, with minimum healthy 100% and maximum 200%.
    - Health-check grace period 60 s, deployment circuit breaker with rollback.
    - Deregistration delay about 90 s. Resume IQ uses 120 s, because its AI calls run up to 100 s and gunicorn's graceful timeout is 110 s.
  - **Stateful services** (PostgreSQL, Folio with in-process Chroma): **minimum 0%, maximum 100%** (stop, then start). Two copies on one data directory would corrupt it.
  - **Memory:** each container gets a soft reservation and a hard limit. Proposed starting points, measured and adjusted after launch:

    | Container | Reservation / hard limit (MiB) |
    |---|---|
    | Open Door | 256 / 512 |
    | Packwright | 256 / 768 |
    | Resume IQ | 320 / 640 |
    | Folio | 512 / 1024 |
    | PostgreSQL | 256 / 512 |
    | Scheduled jobs | 128 to 256 each, measured (a full Django process may need more than 128) |

  - Upgrade path: t3a.large (8 GB), about $27/mo more.
- **PostgreSQL 17 with pgvector:**
  - An ECS service with its data at `/data/postgres`. Its port is bound to the Docker bridge gateway (`172.17.0.1:5432`), and the apps connect there. It's never published on a public interface.
  - The init superuser is used only for setup, which:
    - pre-creates the `vector` extension;
    - creates each app's database owned by its own non-superuser role (Open Door's role gets `CREATEROLE` for its bootstrap);
    - revokes `CONNECT` from `PUBLIC` on both databases.
  - Neither app's runtime login is a superuser, so Open Door's row-level security holds.
  - **Connection budget** (checked on the server 2026-12-09, for Resume IQ 1.2.0): `max_connections` 100 and `superuser_reserved_connections` 3 (the defaults; the service sets neither), so the two apps share 97, with no per-database or per-role limit. Open Door: up to 15 per task (SQLAlchemy's default pool, 5 plus 10 overflow), 30 during its deploy, and its hourly cleanup up to 15 more. Resume IQ: up to 24 per task (16 Django connections plus 8 for tailoring streams), 48 during its deploy, plus its setup and cleanup tasks. A Resume IQ deploy peaks near 80; Resume IQ and Open Door deploying at the same time could reach about 96, so **never run their deploys at the same time**. Packwright and Folio use MongoDB and don't count.
- **MongoDB Atlas (existing M0 cluster):**
  - One database and one user per app (Packwright and Folio).
  - Before go-live, remove old users and network entries, then allow only the Elastic IP (plus James's IP if he wants).
  - TLS on. Connection strings name the database.
- **Load balancer:**
  - One ALB **pinned to exactly 2 subnets**, one in the instance's Availability Zone. Each enabled zone adds a billed public IP.
  - ACM certificate `*.jameslittlefield.net`, HTTP to HTTPS redirect, idle timeout 120 s.
  - Host rules: `opendoor.`, `packwright.`, `resumeiq.`, and `folio.` each go to that app's target group. **The default action is a fixed 404.**
- **Firewall (AWS WAF), three rate-based rules, 5-minute windows:**
  1. **General:** about 2,000 requests per IP, all hosts, excluding Anthropic's ranges.
  2. **Expensive paths:** about 100 per IP, excluding Anthropic's ranges. Scoped to the POST routes that do real work:

     | App | Routes |
     |---|---|
     | Open Door | sandbox start, conversation turns |
     | Resume IQ | `/api/ai/*`, guest start |
     | Folio | generate, template AI, brand extract, demo start |
     | Packwright | `/api/audit/*`, PDF exports, `/mcp` |

  3. **Anthropic's ranges** (`160.79.104.0/21`, `153.61.208.0/20`): their own, higher limit.

  Rate rules block only while an IP is over the limit. Detection can lag a few minutes. **No AWS managed rule groups:** the common rule set's 8 KB body rule would block photo uploads.
- **Fallback page and failover** (James chose this; the review corrected the wiring):
  - **Fallback site:** an S3 bucket and one CloudFront distribution serving all four subdomains with the same certificate. A small viewer-request function picks each app's page by Host header and serves it for every path. Each page says "back shortly" and links the app's video, its case study, and the other apps. Open Door's video is copied into the bucket.
  - **Records:** for each app, a failover pair in Route 53:
    - PRIMARY: alias to the ALB, with **Evaluate Target Health off**. With it on, an empty or unhealthy target group for one app would fail over every subdomain.
    - SECONDARY: alias to CloudFront.
  - **Health check:** Route 53 health checks of type **CloudWatch alarm**, one per app, on that target group's `HealthyHostCount < 1`, with missing data treated as breaching. They don't probe the subdomain itself, so they keep working after failover and fail back cleanly. They also add no traffic to WAF.
  - **Timing:** failover takes about 2 to 3 minutes.
  - **Rollout:** each app's pair is created only when that app goes live.
  - **Retirement:** delete the pair and create a simple alias to CloudFront.
  - **Known trade-off** (2026-11-19): failover follows the ALB's liveness checks, so it covers a dead app or a dead server, but not a database that's down while the app process is up. Then the app shows its own error messages. That's the price of not restarting apps in a loop during a database blip. Accepted.
- **Secrets:** SSM Parameter Store SecureString under `/portfolio/<app>/*`. James enters the values; they're never committed.
- **IAM, one set per app:**
  - Its own task execution role and task role, which can read only `/portfolio/<app>/*`.
  - **GitHub OIDC deploy role:** trust is pinned to that repo's `main` branch (or a GitHub environment). It can only:
    - push to the app's ECR repository;
    - register task definitions in the app's own families;
    - run the app's own one-off task;
    - update the app's own service;
    - pass the app's own two roles.

  So no repo can read another app's secrets (at the IAM and SSM layer only; see the 2026-11-22 entry in section 8).
- **Scheduled jobs:** EventBridge Scheduler runs these as ECS tasks on the instance (each with its own task definition), hourly: Open Door cleanup, Resume IQ guest cleanup plus `flushexpiredtokens`, and Folio session cleanup. Packwright's labels expire through a MongoDB TTL index.
- **Images:** one ECR repository per app (keep the last 5), built for amd64.
- **Deploys:** each app repo gets a workflow that runs on a push to `main`, after CI passes. It:
  1. builds and pushes the image;
  2. registers the task definitions;
  3. runs the migration or setup task and waits for exit 0;
  4. updates the service and waits until it's stable;
  5. smoke-tests: `GET /` returns 200, readiness returns 200, and an API probe returns its expected code.
- **Infrastructure as code:** AWS CDK (TypeScript) in a new `portfolio-infra` repo. James runs `cdk diff` and `cdk deploy`. It has two parts:
  - **A long-lived part** that survives teardown: DNS records, health checks, the certificate, the fallback site, and the retained data volume. No cross-stack references block teardown.
  - **The app part:** the instance, ALB, WAF, cluster, services, and roles.

### 5.6 Cost (recomputed by the infrastructure reviewer; us-east-1 list prices)

| Item | Per month |
|---|---|
| EC2 t3a.medium | $27.45 |
| EBS: 30 GB root + 20 GB data (gp3) + daily snapshots | about $5 |
| ALB (hourly + low LCU) | about $17.50 |
| Public IPv4: 2 for the ALB, 1 Elastic IP | $10.95 |
| WAF: web ACL, 3 rules, requests | about $8.50 |
| Fallback: CloudFront free plan, S3, alarm-based health checks | about $0 to $1 |
| CloudWatch, ECR | about $1 to $2 |
| SSM, Scheduler, DLM, Budgets | $0 |
| **Hosting total** | **about $72** |
| AI, enforced by the apps (Anthropic's hard backstop is $58) | up to $50 |
| OpenAI and Voyage | cents |
| **Most in a month** | **about $125 to $130** |

The total holds only if the ALB stays at 2 subnets. Six would add about $15 in public IPv4 charges.

### 5.7 Operations

- **Alarms, emailed through SNS:**
  - Per-app target group with no healthy host (these also drive failover).
  - ALB 5xx rate.
  - EC2 system status failure (automatic recovery).
  - EC2 instance status failure (reboot action).
  - `CPUCreditBalance` below about 100.
  - Memory used over 85% and data disk over 80% (CloudWatch agent, a few metrics only).
  - Any scheduled task exiting non-zero or failing to start.
- **Logs:** CloudWatch, kept 14 days. Container Insights off.
- **Patching:** monthly, overnight (US Eastern). On AL2023, upgrade with `dnf upgrade --releasever=<latest>`, then reboot. The reboot takes all four apps down for about 3 minutes, and the fallback covers most of it. Accepted trade-off.
- **Restore runbook:** rebuild the instance from CDK, attach the retained data volume (or a snapshot), and re-run the setup tasks.
- **Atlas:** M0 pauses after 30 days with no connections. Not a risk while the apps run.

### 5.8 Portfolio changes (`my-portfolio`, `app/data/projects.ts`)

- **Live demo links:** set each project's `links.demo` to `{ url, enabled: true }` once its app is live and has passed its go-live checks.
- **Stale lines to fix:**
  - Packwright: "Claude Opus 5" (line 215) becomes Opus 5.5.
  - Resume IQ:
    - "Haiku 4.5 ... Sonnet 4.6" (line 574) becomes Haiku 5.5 / Sonnet 5.5.
    - "PostgreSQL 15" (line 536) becomes 17.
    - "RDS, Secrets Manager" (line 539) is out of date.
    - The "50 AI calls per user per month" stat doesn't fit demo mode.
  - Folio's model line becomes Sonnet 5.5. Its infra line ("Docker, GitHub Actions, AWS") needs no Fargate fix.
  - Any "Fargate" infra line becomes ECS on EC2.
- **Demo-mode note:** one line in the Resume IQ and Folio case studies saying that account sign-in is built and tested, and that the public demo runs without accounts.
- **Required before launch:** move the portfolio's own deploy to OIDC, and delete its stored access key (5.10, item 1).

### 5.9 Order of work, and go-live checks

1. **Foundation** (`portfolio-infra`, plus outside services):
   - **In AWS:**
     - Install the AWS CLI and CDK.
     - **Account baseline (5.10):** root MFA, an admin user, CloudTrail, Access Analyzer, EBS default encryption, Cost Anomaly Detection.
     - Replace the portfolio's access key with OIDC.
     - GitHub hardening for all five repos.
     - Instance and retained data volume, IMDS lock-down, swap, DLM.
     - Cluster, PostgreSQL service and roles.
     - ALB pinned to 2 subnets, WAF.
     - Fallback site with placeholder pages.
     - Per-app IAM and OIDC roles, ECR, SSM parameter names.
     - Alarms and budgets.
   - **Outside AWS:**
     - Anthropic: four app workspaces plus the dev workspace, limits, and alerts.
     - A Turnstile site for the four hostnames.
     - Atlas users and network access.
     - An OpenAI project limit.
2. **Packwright:**
   - The changes in 5.4.
   - Fast-forward `main` (OK).
   - Deploy, create its DNS pair, and run its go-live checks.
3. **Open Door:**
   - The stale-card fix (no paid runs).
   - The changes in 5.4.
   - The release PR into `main` (OK). Its CLAUDE.md requires a paid live eval run for a release. That's waived for this launch under James's no-expensive-runs rule; record the waiver in the PR.
   - Deploy, setup task, DNS pair, go-live checks.
4. **Resume IQ:**
   - Merge into `main` (OK).
   - Demo mode and the changes in 5.4.
   - Deploy, DNS pair, go-live checks.
5. **Folio:**
   - The changes in 5.4.
   - Fast-forward `main` (OK).
   - Deploy, the seed run (paid, OK), DNS pair, go-live checks.
6. **Portfolio:** after the rewrite has launched on its own track, enable each "Live demo" link and update the copy (5.8).

**Go-live checks for each app** (all must pass before its link is enabled):
- The smoke tests pass.
- A visitor from a second network can start a demo, and the per-IP limit sees the real IP.
- The budget refuses cleanly when it's set to $0, and the free path shows.
- **Failover drill:** stop the app's service. Only that subdomain moves to the fallback within about 3 minutes, and it moves back after a restart.
- `docker stats` shows memory within its limits.

- **The security go-live checks** in 5.10.

**The resume goes out** only after the rewrite, Open Door, and Packwright are live and have passed these checks.

### 5.10 Security

This section was added 2026-11-19 at James's request. It collects what the design already does and adds what a dedicated security pass found missing.

**Already in the design**
- **No visitor accounts.** No passwords, emails, or login endpoints in production. Resume IQ's account, schema, and Swagger routes and Folio's login are closed.
- **Visitors are isolated:**
  - Open Door: one sandbox per visitor, separated by row-level security.
  - Resume IQ: one guest per visitor.
  - Folio: one session per visitor, with every route scoped to it.
  - Packwright: labels are reachable only by unguessable link, and editing needs an edit token.
- **Secrets:** stored in SSM SecureString, with per-app IAM roles, so no repo's deploy can read another app's secrets. Deploys use GitHub OIDC (no stored keys). Each image has a `.dockerignore`.
- **Network:**
  - Only the ALB is public. The instance accepts only ALB traffic, and there's no SSH.
  - PostgreSQL listens on the Docker bridge only, with non-superuser app roles and `CONNECT` revoked from `PUBLIC`.
  - Chroma is in-process, so its pre-auth RCE has no network path.
  - Containers can't reach the instance metadata service.
- **Edge:** TLS at the ALB, HTTP redirected to HTTPS, unknown hosts get a 404, and AWS WAF rate rules.
- **Abuse controls:** Turnstile, per-IP limits on the real client IP (forged `X-Forwarded-For` ignored), CSPs updated for Turnstile only, and the cost system in 5.2. The cost system is the defense against "denial of wallet" (OWASP LLM Top 10: Unbounded Consumption).

**Checked on 2026-11-19, read-only**
- **No `.env` file is tracked in any repo.**
- **No real API keys found in git history:**
  - Every Anthropic, OpenAI, and AWS key-like string is a short placeholder or test value ("sk-ant-test", "sk-ant-example", the bare word "AKIA").
  - The one MongoDB URI with a password is a local Docker placeholder (`user:***@db`).
  - This matters because **all four app repos are public on GitHub.**
- **GitHub settings:**

  | Repo | Secret scanning + push protection | Dependabot security updates | `main` protected |
  |---|---|---|---|
  | Resume IQ | on | off | yes |
  | Folio | **off** | off | yes |
  | Packwright | on | off | yes |
  | Open Door | **off** | off | **no** |

  - Only Open Door runs gitleaks in CI.
  - Workflows reference actions by version tag, not commit SHA.
- **The portfolio deploys with a long-lived AWS access key** stored in GitHub secrets (`my-portfolio/.github/workflows/deploy-aws.yml`). Its IAM permissions are unknown.
- **No raw-HTML rendering of visitor or AI text** in Resume IQ, Folio, or Open Door. Packwright renders label SVG through `v-html`, but `label-core/src/render/toSVG.ts` escapes every interpolated value (`escapeXml`).

**Additions**

1. **The portfolio's long-lived AWS key (high).**
   - This is the one place in the whole setup where a leak could cost far more than $50. An attacker with a broad AWS key could run up an unbounded bill (for example, crypto mining), and the AI budget doesn't cover AWS.
   - **Before launch:** check what that key's IAM user can do (a leftover admin key from the old ECS setup is likely). Replace it with an OIDC role limited to syncing the portfolio's S3 bucket and invalidating its CloudFront distribution. Then delete the key.
   - This was optional in v2 and is now required.
2. **AWS account baseline** (foundation step; free or nearly free):
   - **Root user:** MFA, no access keys, not used day to day. James works as an MFA-protected admin user, using IAM Identity Center or an IAM user.
   - **Logging and checks:**
     - CloudTrail management-events trail, to a private S3 bucket with a 90-day lifecycle.
     - IAM Access Analyzer.
     - EBS encryption on by default.
   - **Cost Anomaly Detection** emailing James. It catches an AWS-side runaway that the AI budget can't.
   - **Buckets:** every new bucket is private with Block Public Access on. The fallback bucket is served only through CloudFront origin access control. Don't flip account-wide Block Public Access until checking how the portfolio bucket is served today.
   - **GuardDuty:** start its 30-day free trial at launch. Keep it if its estimated monthly cost is a few dollars. **[James decides after the trial.]**
3. **GitHub hardening** (free):
   - Turn on secret scanning and push protection for Folio and Open Door.
   - Turn on Dependabot security updates for all four. **No `dependabot.yml` for Folio and Packwright** (James, 2026-11-19): security fixes only, with no routine version-update PRs. Resume IQ and Open Door keep theirs.
   - Protect Open Door's `main`: status checks, no force pushes.
   - Copy Open Door's gitleaks job into Resume IQ, Folio, and Packwright, and run it once over full history before launch.
   - **Workflows:**
     - Default `permissions: contents: read`, with `id-token: write` only on the deploy job.
     - Pin third-party actions (including `aws-actions/*`) to commit SHAs.
     - Deploy jobs run in a GitHub `production` environment limited to `main`, and each OIDC role trusts only that environment.
     - Required (James, 2026-11-22): James's approval on that environment, so every deploy waits for his click.
4. **Staying patched through the search:**
   - ECR scan-on-push (basic, free).
   - Weekly scheduled dependency audits in every repo (Open Door already runs one on Mondays).
   - Rebuild and redeploy each image monthly, the same night as OS patching, to pick up base-image fixes.
   - Watch for a patched Chroma release.
5. **Container hardening:**
   - Every container: drop all Linux capabilities, no privileged mode, `no-new-privileges`, and a read-only root filesystem where the app allows it (writable volumes and `/tmp` only). The builder checks each app.
   - PostgreSQL: `scram-sha-256` authentication, with generated passwords kept in SSM.
6. **Edge and logs:**
   - ALB TLS policy at TLS 1.2 or higher (the TLS 1.3 policy).
   - ALB access logs to S3 with a 14-day lifecycle, for investigating abuse (cents).
   - The CloudFront fallback uses the managed security-headers policy.
7. **AI-specific risks** (OWASP LLM Top 10):
   - **Prompt injection has a small blast radius:**
     - Open Door's tools only reach the visitor's own sandbox, writes need a person's confirmation, and its red-team evals pass.
     - Folio has no tools, and retrieved text is escaped.
     - Resume IQ has no tools, and its outputs are schema-checked.
     - Packwright's vision output is schema-checked, and the rule engine does the judging.
   - **Model output is escaped wherever it's shown** (see above). Keep tests covering it.
   - **No other visitor's data ever enters a model call.** System prompts aren't secret.
   - **Embarrassing output:** Open Door screens every message. The other apps rely on Claude's own safety, and everything stays private to the visitor. Accepted.
8. **Privacy pages** name every processor: Anthropic (AI), OpenAI (Folio embeddings), Voyage (Open Door search), Cloudflare (bot check), AWS (hosting), and MongoDB Atlas. They state the retention: 24 hours in the app, 7 days in backups, 14 days in logs. Resume IQ keeps its "don't upload a real resume" notice.
9. **MFA on every account that controls this:** AWS, GitHub, the Anthropic Console, OpenAI, Voyage, Cloudflare, MongoDB Atlas, Unsplash, and the domain registrar. Turn on registrar lock. **[James's action.]**
10. **Incident runbook** (one page in `portfolio-infra`):
    - **AI spend spike:** set that app's `AI_MONTHLY_BUDGET_USD=0` and restart the service. That's the clean off switch: the landing page then shows the free path too. Disabling the Anthropic key or archiving the workspace is the instant backstop, but on its own the landing page keeps offering live AI.
    - **Leaked secret:** rotate it in SSM and restart the service. For an AWS key, deactivate it and check CloudTrail.
    - **App compromised or defaced:** scale its service to 0. Route 53 fails its subdomain over to the fallback page on its own. Investigate from the logs and CloudTrail, and restore from a snapshot if needed.
    - **AWS bill spike:** the anomaly email leads to Cost Explorer. Stop the instance if needed.

**Security go-live checks** (added to each app's checks in 5.9):
- **From outside:** only ports 80 and 443 answer, on the ALB. The instance's own IP answers nothing, and the PostgreSQL and app ports are unreachable.
- **From inside a container:** the metadata address `169.254.169.254` is unreachable.
- **Closed routes:** demo-mode and closed routes return 404, and API docs are off.
- **Cross-visitor test:** a second visitor can't read or change the first visitor's work.
- **IP spoofing:** a forged `X-Forwarded-For` doesn't change the rate-limit key.
- **Headers:** CSP (with Turnstile), HSTS, `nosniff`, and frame protection are present.
- **The image:** no `.env` inside, and the ECR scan shows no critical findings.
- **Review:** every implementation PR gets a security review before James merges it.

**Cost of these additions:** about $0 to $1 a month (CloudTrail and ALB-log storage), plus GuardDuty if James keeps it after the trial.

## 6. Left to the builder

- How each stack implements the ledger, pacing, Turnstile checks, sessions, and cleanup, within the rules in 5.2 and 5.3.
- Exact thresholds and memory numbers, measured after launch.
- The CDK structure within the two-part split.
- Wording of friendly messages and notices, following the writing rules.

## 7. Calls I made (for James to check)

1. **Access:** no accounts in production, with per-app caps plus per-visitor privacy.
2. **Subdomains:** `opendoor.`, `packwright.`, `resumeiq.`, and `folio.jameslittlefield.net`.
3. **Budget split** $20 / $10 / $10 / $10, with Anthropic limits $2 above each, plus a dev workspace for paid runs.
4. **Pacing:** daily allowance up to 3x the even share, with floors of $1.00 (Open Door) and $0.50.
5. **Per-visitor allowances** in dollars: $0.50 Open Door, $0.15 Resume IQ and Folio, and 5 reads per IP per day for Packwright.
6. **Every app gets a dollar ledger** following Open Door's pattern, with SDK retries off.
7. **Folio:** fallbacks off, and Chroma moves in-process.
8. **Packwright:** saved labels expire after 7 days with a cap of about 1,000 and a 64 KB limit. The MCP allowance for Anthropic's range becomes a setting, at about 1,000 an hour.
9. **Resume IQ:** no admin path in production.
10. **Server:** t3a.medium (x86), standalone with a pinned AMI, a retained data volume, and an Elastic IP. CDK in `portfolio-infra`, applied by James.
11. **Failover:** driven by alarms on each target group's healthy-host count.
12. **EU AI Act mark:** Open Door only, for now.
13. **Voyage's** small, uncapped spend is accepted.
14. **Location:** this document lives in `portfolio-infra/docs/design/` (moved 2026-11-19). The master plan is `portfolio-infra/PLAN.md`.

## 8. Decisions log

- **Fallback page** for outages and retirement (James). Wiring corrected in v2 (5.5).
- **AWS WAF kept and widened** to all four apps (James), carrying forward Packwright's 2026-10-11 decision. Three rules in v2.
- **Atlas:** existing M0 cluster, us-east-1 (James).
- **Retired apps:** fully removed from AWS, so nothing to clean up (James).
- **Packwright's test keys in production** (James, 2026-11-19): production refuses Cloudflare's test keys unless every `TURNSTILE_HOSTNAMES` entry is `localhost` or `127.0.0.1`. The local production-like container (`NODE_ENV=production`, test keys) still starts, and no deployed hostname can use them. This narrows 5.3's "production refuses the test keys".
- **Packwright's visitor key is a keyed hash** (James, 2026-11-19): HMAC-SHA256 under a new `AUDIT_IP_HASH_KEY` (at least 32 characters, required in public mode), like Open Door's `SANDBOX_IP_HASH_KEY`. A plain SHA-256 of an IPv4 address can be reversed in minutes. The real value goes in SSM at deploy.
- **Resume IQ's test keys in production** (James, 2026-11-20): the same rule as Packwright's. With `DEBUG` off, production settings refuse Cloudflare's test keys unless every `ALLOWED_HOSTS` entry is `localhost` or `127.0.0.1`. The CI Docker job and the local production-like Compose run still start with the always-pass keys, and no deployed hostname can use them. This narrows 5.3's "production refuses the test keys" for Resume IQ.
- **A compromised deploy is treated as reaching the shared server** (James, 2026-11-22): each app's deploy role can register its own task definitions (the ECS API has no resource-level control for that), and on the one shared server a task definition can mount host paths, so a compromise of one repo's production deploy is treated as able to reach the server and so the other apps. This narrows 5.5's "So no repo can read another app's secrets" to the IAM and SSM layer only. Accepted, with these guards: every repo's GitHub `production` environment requires James's approval before any deploy runs (5.10's optional item 3 becomes required); privileged containers are refused twice (the ECS agent setting `ECS_DISABLE_PRIVILEGED=true` and an IAM deny on registering privileged task definitions); each deploy role can point its service only at its own task-definition families; scheduled jobs run a pinned task-definition revision, never "latest". The same acceptance covers a deploy role pointing its own service at another app's target group (ECS has no condition key for target groups), so a compromised deploy could also serve traffic on another app's hostname. Moving task definitions into CDK was considered and set aside, because it would rewrite the Phase 3 deploy flow.
- **GuardDuty is skipped** (James, 2026-11-23): its 30-day trial (5.10, item 5) was not started. The apps do not depend on it; the remaining guards are CloudTrail, Access Analyzer, the alarms, and the approval on every `production` deploy. It can be turned on later with one command (`aws guardduty create-detector --enable`).

## 9. What the full review changed (v1 to v2)

Five independent reviewers checked v1: one per app against its code, and one on AWS and costs against current documentation. The main changes:

- **Budget pacing was too tight.** A single worst-case reservation was about a whole day's even share. Fixed with burst pacing and floors, smaller reservations, SDK retries off, dollar-based visitor allowances, and settling unbilled failures to $0.
- **The failover health check couldn't fail back** (it would have checked the fallback itself), and the ALB alias would have failed over every app at once. Fixed with alarm-based checks and Evaluate Target Health off.
- **Data could be lost.** A routine CDK deploy could replace the instance, and rolling deploys would have run two PostgreSQL or Chroma copies on one data directory. Fixed with a standalone instance, a pinned AMI, a retained data volume, and stop-then-start deploys for stateful services.
- **Security gaps:**
  - Chroma was reachable from the other apps' containers (now in-process).
  - Containers could reach the instance's credentials (IMDS lock-down).
  - One repo's CI could read another's secrets (per-app roles).
  - Packwright had no `.dockerignore`, so its local `.env` would have gone into the image.
  - Folio's IP trust could be forged.
- **Things that would break on launch:**
  - Turnstile blocked by the CSPs.
  - Random 502s from short keep-alives.
  - Open Door's jobs ignoring their commands.
  - Resume IQ's `main` holding no app.
  - Expired guests getting 500s and a hidden login page.
  - Folio's seed unable to reach Chroma.
  - Folio's health check always answering 200.
- **Corrections:**
  - Costs recomputed.
  - Voyage has no spend cap.
  - Anthropic alerts are in dollars.
  - Limit errors come back as 400, 402, or 429, depending on which limit was hit.
  - Anthropic has a second outbound IP range.
  - Per-app work sizes increased.

## 10. Decisions from the v2 review (James, 2026-11-18)

1. **Open Door's stale-card fix ships before launch, with no paid runs.**
   - Its rules' eval run and video re-take are waived for launch.
   - Videos wait until after deployment.
   - Any other "expensive paid run" before launch is out. Small ones, such as Folio's seed (a few cents of embeddings), still need his per-run OK.
2. **Packwright's live photo reads become public**, behind the bot check, the budget, and the per-IP allowance. This reverses the 2026-10-18 shared-key decision.

No open questions remain.

**James's own to-dos, outside the code:**
- Set the Anthropic organization spend limit.
- Apply for Unsplash production access for Folio.
- Check what the portfolio's AWS access key can do (5.10, item 1).
- Turn on MFA everywhere and lock the domain at the registrar (5.10, item 9).
- After GuardDuty's 30-day trial, keep it or turn it off. (Skipped, James, 2026-11-23: see the decisions log.)
