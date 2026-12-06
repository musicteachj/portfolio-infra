export type AppSlug = 'opendoor' | 'packwright' | 'resumeiq' | 'folio'

export interface AppSpec {
  slug: AppSlug
  repo: string // GitHub repo, owner/name
  // GitHub's numeric repo ID. The deploy role trusts GitHub's immutable OIDC subject, which names
  // the repo by ID, so a renamed or deleted-and-recreated repo can never inherit the role. A
  // recreated repo gets a new ID, and this value must be updated before it can deploy.
  repoId: number
  host: string // full hostname
  containerPort: number
  livenessPath: string // target group health check
  deregistrationDelaySeconds: number
  listenerPriority: number
  stateful: boolean // Phase 3: stop-then-start deploys
  expensivePaths: string[] // WAF regexes on the URI path, POST only
  live: boolean // Phase 3 flips this when the app goes live
  // Scheduled jobs, run hourly as the task definition family `<slug>-<name>`. memoryNote is
  // descriptive only: the real limit is in the app's task definition.
  jobs: { name: 'cleanup'; memoryNote: string }[]
  // Alarms on a fixed log line the app writes, matched word for word in the JSON `message` field.
  // Each becomes the alarm `<slug>-<name>`, emailed (once live) when the line appears at all in five
  // minutes. The app's own tests pin the words, since changing them breaks the filter.
  logAlarms?: { name: string; message: string; description: string }[]
}

const DOMAIN = 'jameslittlefield.net'

// Each pattern that ends in `/?$` matches with or without a trailing slash. The WAF lowercases the
// path first, so every pattern here must be lowercase.
// WAF caps one regex pattern set at 10 patterns, so Folio's three workspace
// routes share one pattern instead of getting one each.
export const APPS: readonly AppSpec[] = [
  {
    slug: 'opendoor',
    repo: 'musicteachj/open-door',
    repoId: 1396637807,
    host: `opendoor.${DOMAIN}`,
    containerPort: 8000,
    livenessPath: '/api/v1/health/live',
    deregistrationDelaySeconds: 90,
    listenerPriority: 10,
    stateful: false,
    expensivePaths: ['^/api/v1/sandboxes/?$', '^/api/v1/assistant/conversations/[^/]+/turns/?$'],
    live: true, // 2026-11-24: deployed (v0.9.0), go-live checks at budget 0 passed (Phase 3 Task 5)
    jobs: [{ name: 'cleanup', memoryNote: '128 MiB' }],
    logAlarms: [
      {
        // apps/api/app/modules/sandbox/routes.py, DAY_LIMIT_LOG_MESSAGE
        name: 'sandbox-day-limit',
        message: 'Sandbox day limit reached',
        description: "The day's 1,000 sandbox starts are used up: new visitors are turned away until midnight UTC",
      },
    ],
  },
  {
    slug: 'packwright',
    repo: 'musicteachj/packwright',
    repoId: 1341196483,
    host: `packwright.${DOMAIN}`,
    containerPort: 3000,
    livenessPath: '/health/live',
    deregistrationDelaySeconds: 90,
    listenerPriority: 20,
    stateful: false,
    expensivePaths: ['^/api/audit/', '^/api/labels/(upc-a|ghs|us-food)/export/?$', '^/mcp/?$'],
    live: true, // 2026-11-23: deployed, go-live checks at budget 0 passed (Phase 3 Task 3)
    jobs: [],
  },
  {
    slug: 'resumeiq',
    repo: 'musicteachj/smart-resume-builder',
    repoId: 1107835365,
    host: `resumeiq.${DOMAIN}`,
    containerPort: 8000,
    livenessPath: '/health',
    deregistrationDelaySeconds: 120,
    listenerPriority: 30,
    stateful: false,
    expensivePaths: ['^/api/ai/', '^/api/demo/start/?$'],
    live: true, // 2026-11-25: deployed (1.0.0), go-live checks 1 to 13 passed (Phase 3 Task 7)
    jobs: [{ name: 'cleanup', memoryNote: '256 MiB, a full Django process (the design allows 128 to 256)' }],
  },
  {
    slug: 'folio',
    repo: 'musicteachj/brand-content-studio',
    repoId: 1277403684,
    host: `folio.${DOMAIN}`,
    containerPort: 8000,
    livenessPath: '/api/health/live',
    deregistrationDelaySeconds: 90,
    listenerPriority: 40,
    stateful: true,
    expensivePaths: [
      '^/api/workspaces/[^/]+/(generate/|templates/[^/]+/(ai-fill|fill-from-document)/?$|brand/extract/?$)',
      '^/api/auth/demo-login/?$',
    ],
    live: true, // 2026-11-26: deployed (1.0.0), go-live checks 1 to 12 passed, 13 waits on its ledger row (Phase 3 Task 9)
    jobs: [{ name: 'cleanup', memoryNote: '128 MiB' }],
  },
]
