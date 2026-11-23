# Phase 2: decisions made during the build, and open follow-ups

Phase 2 was built task by task with a review after each task (2026-11-22 and 2026-11-23). Where the plan was silent, wrong, or in conflict with the design, the builder made a call and kept going. This page lists every one of those calls, what each costs if it turns out wrong, and the small items that are still open. James's own decisions are in the design's decisions log (section 8) and are not repeated here.

## Calls made during the build

| # | Call | Why | Cost if wrong |
|---|---|---|---|
| 1 | The first commit went straight onto `main`; later work used branches and PRs | The repo had no commits, so no branch or worktree was possible | None |
| 2 | Folio's three workspace regexes merged into one WAF pattern (9 in all) | WAF allows at most 10 patterns per regex set | One line in `lib/apps.ts` |
| 3 | `tsx` added to run the CDK app | The plan's dependency list had no TypeScript runner | One dev dependency |
| 4 | All 89 recommended CDK feature flags set before the first deploy | Changing flags after a deploy can replace resources | Revert `cdk.json` before any further deploy |
| 5 | The alert topic's policy (EventBridge and CloudWatch may publish, this account only) lives in the baseline stack | The apps stack only imports the topic, and CDK ignores policies on imported topics | Move one statement |
| 6 | The GitHub OIDC provider uses CDK's native resource | The plan's test asserts a real `AWS::IAM::OIDCProvider` | A type rename |
| 7 | The baseline subscribes its $5 anomaly alert to AWS's existing default monitor instead of creating one | An account may have only one AWS services monitor, and AWS had already made it | One resource and one config value |
| 8 | The data volume's filesystem label is `pfolio-data` | XFS labels allow 12 characters; the plan's `portfolio-data` stopped the first boot | None |
| 9 | Format only when `blkid -p` exits 2, and only after the device appears | Never format a volume that has any signature | None |
| 10 | Swap is made with `dd`, not `fallocate` | `swapon` on a fallocated XFS file is unreliable | None |
| 11 | PostgreSQL (and Folio in Phase 3) runs only where the ECS attribute `data-mounted` is `true`, rewritten on every boot before ECS starts | A missing `/data` must never put a database on the root disk | One unit and one placement constraint |
| 12 | IMDS settings sit on the instance itself; no launch template | A launch template on an instance is replace-on-update | Only changeable before the first deploy (done) |
| 13 | The instance depends on the cluster and on the internet gateway attachment and routes | First-boot registration, and stack deletion without "mapped public address" errors | None |
| 14 | The host-network PostgreSQL user (uid 999) is blocked from instance metadata, and the CloudWatch agent runs as root explicitly | Host networking bypasses the container IMDS rule; uid 999 on the host is `systemd-oom`, which never needs IMDS | One iptables line |
| 15 | The instance role is denied `/portfolio/*` parameters | The Session Manager managed policy allows reading every parameter | Phase 3 reads app secrets from the laptop, never on the server |
| 16 | PostgreSQL's health check start period is 180 s | A slow first `initdb` on standard CPU credits must not be cut off | None |
| 17 | No deployment circuit breaker on the `postgres` service | The breaker counted "no container instances" as failures during the 3-minute first boot | A crash loop no longer fails a deploy fast (stops still email) |
| 18 | Deploy roles may point their service only at their own task-definition families (`ecs:task-definition` condition), and the server refuses privileged containers | Narrows what a compromised deploy can do | Phase 3 must pass full revision ARNs |
| 19 | Execution and task roles trust ECS only from this account (`aws:SourceAccount`) | Defense in depth | None observed |
| 20 | ECR repositories and log groups are deleted with the apps stack (`emptyOnDelete`) | Fixed names in a rebuildable stack would block a rebuild | Images are rebuilt by each app's CI |
| 21 | The long-lived stack reads the load balancer's parameters only when an app is live | It deploys before the apps stack | None |
| 22 | The fallback site stays `RETAIN`, as the plan says | Kept through teardowns | Re-creating the long-lived stack needs manual cleanup (`docs/runbooks/restore.md`) |
| 23 | Alarms that can fire on day one also email when they clear | So an expected alarm is not left looking open | A few extra emails |
| 24 | WAF normalizes the path (URL decode, normalize, lowercase) before the expensive-path match, and patterns accept a trailing slash | Case or a trailing slash would otherwise dodge the 100-request limit | None |
| 25 | The portfolio workflow hardcodes distribution `E1LYCW0Q332784` instead of reading a secret | The role allows only that ID, and a secret's value cannot be checked | None |
| 26 | The Phase 3 plan was aligned with James's 2026-11-22 decision and the instance-role deny: required approval on every `production` environment, pinned schedule revisions, Folio placement, a `workflow_dispatch` redeploy, passwords pasted into the session | Consistency with the design and the deployed code | Phase 3 adjusts those steps |
| 27 | Anthropic: the four existing app workspaces became the production workspaces, and a new `dev` workspace carries local and paid runs | They already existed, with history | Move local keys to `dev` before each go-live |

## Open follow-ups

**Before Phase 3 starts (runbooks and Phase 3 plan):**
- Re-check that paused schedules stay `DISABLED` after any `PortfolioApps` deploy, and add the plan's revision check to each runbook deploy step.
- After each app release, run the revision check and a `PortfolioApps` deploy, so a schedule never points at an image that has aged out of ECR (keep 5).
- After a rebuild, expect "job failed to start" emails until each app's workflow pushes an image again.
- `docs/runbooks/restore.md` reuses the shell variable `OLD` in two procedures; rename the volume one to `OLD_VOL`.
- Superuser rotation: mention the container's local-socket login as the fallback if PostgreSQL restarts mid-rotation.
- Phase 3 plan: say how Open Door's SQL script reaches the server (a heredoc paste), with `-v ON_ERROR_STOP=1`.
- The Phase 2 plan's Task 5 "What the script does" list is older than the code (it says `mount -a` and omits the attribute unit and `ECS_DISABLE_PRIVILEGED`).

**Small hardening, any time:**
- The deny on privileged task definitions could use `ForAnyValue:StringEquals` in case `ecs:privileged` is multivalued (the ECS agent setting already blocks privileged containers).
- The portfolio deploy role lacks `s3:AbortMultipartUpload`, which only matters for cleaning up a failed upload of a file over 8 MB.
- The fallback bucket's access policy lacks `s3:ListBucket`, so a missing `/assets/` file returns 403 instead of 404 (matters once Phase 3 adds media).
- If IPv6 instance metadata is ever turned on, add the matching `ip6tables` rule.
- Design 5.5 says deploy roles register task definitions "in the app's own families"; registration has no resource-level control, which the 2026-11-22 decision covers. Reword when the design is next edited.

**Accepted as is:**
- PostgreSQL's local socket inside the container allows login without a password. It is reachable only from inside the container or by host root.
- A change to the instance's metadata options is believed to apply in place; `cdk diff` before every deploy would show a replacement.

**Test and code tidying:** anchor the anomaly-monitor ARN regex; add the Elastic IP association to the gateway-dependency test; tighten the server policy-count test; remove `void acm` and a duplicate `node:fs` import in the fallback tests; fix stray indentation in `test/user-data.test.ts`; the unused `region` parameter of `bootScript`.

**In `my-portfolio` (its own sessions):** two flaky e2e tests (`section-nav` keyboard focus to the Contact heading; `contact` "a send in flight survives..." element outside the viewport), one medium Dependabot alert (`minimatch`, build tooling only), and Dependabot PRs #79 (GitHub Actions major versions, needs a rebase onto the SHA pins) and #80 (TypeScript 7).
