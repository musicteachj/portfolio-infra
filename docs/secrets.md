# Secrets

Every secret the four apps read, by its full SSM name. Each one is a SecureString. The tables list
names only: no value, and no example of one, belongs in this file or in git.

Each app's execution role (`<slug>-execution`) can read `/portfolio/<slug>/*` and nothing else
(`lib/constructs/app-slot.ts`). The task definitions Phase 3 registers name these parameters in
their `secrets` block, so the container sees each one as the env var in the second column.

Plain settings (hostnames, budgets, limits, switches) are not secrets. They live in the task
definition, and each app's section ends with a short list of their names.

## Shared

- **PostgreSQL address for the apps:** `172.17.0.1:5432` (the Docker bridge address of the server;
  nothing outside the server reaches it). Open Door and Resume IQ use it. Packwright and Folio use
  MongoDB Atlas.
- **PostgreSQL superuser password:** `/portfolio/postgres/superuser-password`. It is for setup only
  (creating each app's role and database), and never an app's runtime login. No app's execution
  role can read it.
- **Client-IP trust:** only the load balancer may be trusted, never `*` or `0.0.0.0/0`. Open Door and
  Folio take the VPC CIDR: `FORWARDED_ALLOW_IPS=10.20.0.0/16`. Packwright uses `TRUST_PROXY_HOPS=1`
  (required in production; exactly 1, per `PLAN.md`). Resume IQ uses `NUM_PROXIES=1` (its spec, 5.3).
- **Task definitions are readable across apps:** every deploy role can read every app's task
  definitions (`ecs:DescribeTaskDefinition` has no resource-level control). Nothing secret may ever go
  in a task definition's plain `environment`. Secrets go only through `secrets` references to SSM.
- **Anthropic key:** one per app, at `/portfolio/<slug>/ANTHROPIC_API_KEY`, from that app's own
  Anthropic workspace (which holds its spend limit). The apps never share a key.
- **Open Door's slug is `opendoor`.** Its notes proposed the prefix `/portfolio/open-door/`. The
  names below use `/portfolio/opendoor/`, and Phase 3 updates Open Door's `docs/DEPLOY.md` to match.
- **Turnstile:** each app has its own `TURNSTILE_SECRET_KEY` parameter, even though one Turnstile
  site covers the four hostnames. The site key is public and is a plain setting.

## Open Door (`opendoor`)

Source: `open-door/docs/DEPLOY.md`.

| SSM name | Env var | What it is |
|---|---|---|
| `/portfolio/opendoor/DATABASE_URL` | `DATABASE_URL` | The API's database login URL on the shared PostgreSQL (database `opendoor`) |
| `/portfolio/opendoor/MIGRATION_DATABASE_URL` | `MIGRATION_DATABASE_URL` | The database owner's URL, read by the setup task only |
| `/portfolio/opendoor/CLEANUP_DATABASE_URL` | `CLEANUP_DATABASE_URL` | The cleanup login's URL, read by the setup and cleanup tasks |
| `/portfolio/opendoor/ENCRYPTION_KEYRING` | `ENCRYPTION_KEYRING` | The data-encryption keyring lines, newest first; read by the API only |
| `/portfolio/opendoor/ANTHROPIC_API_KEY` | `ANTHROPIC_API_KEY` | The "Open Door" Anthropic workspace key |
| `/portfolio/opendoor/VOYAGE_API_KEY` | `VOYAGE_API_KEY` | Voyage embeddings key. Optional: without it, handbook search is full-text only |
| `/portfolio/opendoor/TURNSTILE_SECRET_KEY` | `TURNSTILE_SECRET_KEY` | Cloudflare Turnstile secret for the bot check |
| `/portfolio/opendoor/TURNSTILE_SITE_KEY` | `TURNSTILE_SITE_KEY` | Turnstile site key. Open Door's notes keep it as a secret, while the shared convention serves the site key at runtime as a plain value. Storing it as a SecureString is harmless; Phase 3 decides |
| `/portfolio/opendoor/SANDBOX_IP_HASH_KEY` | `SANDBOX_IP_HASH_KEY` | Random key (at least 32 bytes) for hashing visitor IPs |

Not secrets (names only, in the task definition): `APP_ENV`, `APP_ORIGIN`, `FORWARDED_ALLOW_IPS`,
`AI_TRANSPORT`, `AI_MONTHLY_BUDGET_USD`, `AI_PACING_MULTIPLIER`, `AI_DAILY_FLOOR_USD`,
`AI_DAILY_BUDGET_USD`, `AI_SANDBOX_BUDGET_USD`, `SANDBOX_STARTS_PER_HOUR`,
`SANDBOX_STARTS_PER_DAY`, `SANDBOX_STARTS_DAILY_TOTAL`.

## Packwright (`packwright`)

Source: the "Deferred to Phase 2/3" section of
`packwright/docs/plans/2026-11-19-portfolio-demo-readiness.md`. Packwright has no deploy runbook
yet, so this list is built from that section and from the shared conventions in `PLAN.md`.

| SSM name | Env var | What it is |
|---|---|---|
| `/portfolio/packwright/MONGODB_URI` | `MONGODB_URI` | The Atlas connection URI, naming the production database; the database starts empty |
| `/portfolio/packwright/AUDIT_IP_HASH_KEY` | `AUDIT_IP_HASH_KEY` | Random key (at least 32 characters) for hashing visitor IPs. Never the compose file's local dummy |
| `/portfolio/packwright/ANTHROPIC_API_KEY` | `ANTHROPIC_API_KEY` | The "Packwright" Anthropic workspace key |
| `/portfolio/packwright/TURNSTILE_SECRET_KEY` | `TURNSTILE_SECRET_KEY` | Cloudflare Turnstile secret for the bot check |

Not secrets (names only, in the task definition): `NODE_ENV=production` (never declared blank), `AUDIT_PUBLIC=true` (makes `AUDIT_API_KEY` absent and requires Turnstile plus `AUDIT_IP_HASH_KEY`), `TRUST_PROXY_HOPS`, `TURNSTILE_HOSTNAMES`,
`TURNSTILE_SITE_KEY`, `MCP_ALLOWED_HOSTS`, `AI_MONTHLY_BUDGET_USD`, `AI_PACING_MULTIPLIER`,
`AI_DAILY_FLOOR_USD`, `AUDIT_READS_PER_IP_PER_DAY`.

## Resume IQ (`resumeiq`)

Source: `smart-resume-builder/docs/DEPLOYMENT.md`. The service, the migrate task, and the cleanup
task share one environment, so all three read these.

| SSM name | Env var | What it is |
|---|---|---|
| `/portfolio/resumeiq/SECRET_KEY` | `SECRET_KEY` | The Django secret key, generated |
| `/portfolio/resumeiq/DATABASE_URL` | `DATABASE_URL` | The app's database login URL on the shared PostgreSQL (database `resumeiq`) |
| `/portfolio/resumeiq/ANTHROPIC_API_KEY` | `ANTHROPIC_API_KEY` | The "Resume IQ" Anthropic workspace key |
| `/portfolio/resumeiq/TURNSTILE_SECRET_KEY` | `TURNSTILE_SECRET_KEY` | Cloudflare Turnstile secret for the bot check |

Not secrets (names only, in the task definition): `ALLOWED_HOSTS`, `CLIENT_URL`, `DEMO_MODE`,
`TURNSTILE_SITE_KEY`, `RUN_MIGRATIONS`, `AI_MONTHLY_BUDGET_USD`, `AI_PACING_MULTIPLIER`,
`AI_DAILY_FLOOR_USD`, `AI_VISITOR_BUDGET_USD`, `DEMO_STARTS_PER_HOUR`, `DEMO_STARTS_PER_DAY`.

## Folio (`folio`)

Source: `brand-content-studio/docs/DEPLOY.md`.

| SSM name | Env var | What it is |
|---|---|---|
| `/portfolio/folio/MONGODB_URL` | `MONGODB_URL` | The Atlas connection URI, naming the `folio` database |
| `/portfolio/folio/JWT_SECRET_KEY` | `JWT_SECRET_KEY` | Signing key for session tokens. The cleanup task needs it too: the settings module checks it at import in production |
| `/portfolio/folio/ANTHROPIC_API_KEY` | `ANTHROPIC_API_KEY` | The "Folio" Anthropic workspace key |
| `/portfolio/folio/OPENAI_API_KEY` | `OPENAI_API_KEY` | The "Folio" OpenAI project key |
| `/portfolio/folio/UNSPLASH_ACCESS_KEY` | `UNSPLASH_ACCESS_KEY` | Unsplash API access key |
| `/portfolio/folio/TURNSTILE_SECRET_KEY` | `TURNSTILE_SECRET_KEY` | Cloudflare Turnstile secret for the bot check |

The `folio-cleanup` task reads only `MONGODB_URL` and `JWT_SECRET_KEY` from this list.

Not secrets (names only, in the task definition): `APP_ORIGIN`, `CORS_ORIGINS`, `DATABASE_NAME`,
`FORWARDED_ALLOW_IPS`, `AI_MONTHLY_BUDGET_USD`, `AI_PACING_MULTIPLIER`, `AI_DAILY_FLOOR_USD`,
`AI_VISITOR_BUDGET_USD`, `DEMO_STARTS_PER_HOUR`, `DEMO_STARTS_PER_DAY`, `TURNSTILE_SITE_KEY`.
