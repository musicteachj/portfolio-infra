# portfolio-infra

Infrastructure and planning hub for James Littlefield's portfolio AI apps (Resume IQ, Folio, Packwright, Open Door) on AWS.

- `PLAN.md`: the master plan. Phases, status, shared rules, and how to start a fresh chat on any piece.
- `docs/design/`: the approved deployment and cost-safety design (the spec every plan follows).
- `bin/`, `lib/`, `test/`: the AWS CDK app (TypeScript). Shared definitions live in `lib/apps.ts`, `lib/config.ts`, and `lib/shared-params.ts`.

Nothing in this repo is committed or pushed without James's explicit OK.

## Install

```sh
npm ci
```

Node 24 (see `.nvmrc`).

## Test

```sh
npm test
npm run typecheck
```

## Synth, diff, deploy

The AWS profile is `portfolio` (IAM Identity Center sign-in):

```sh
aws sso login --profile portfolio
```

Every `cdk` command needs `ALERT_EMAIL` set in the environment (the baseline stack refuses to synth without it). Use a placeholder here, never a real address in the repo:

```sh
ALERT_EMAIL=you@example.com npx cdk synth --quiet
ALERT_EMAIL=you@example.com npx cdk diff PortfolioBaseline --profile portfolio
ALERT_EMAIL=you@example.com npx cdk deploy PortfolioBaseline --profile portfolio
```

Nothing is deployed without James's OK after he sees the `cdk diff`.
