export const CONFIG = {
  region: 'us-east-1',
  primaryAz: 'us-east-1a', // the server and the data volume; confirmed in Task 2
  secondaryAz: 'us-east-1b', // the ALB's second subnet only
  domain: 'jameslittlefield.net',
  // Account facts, filled in on 2026-11-22.
  // hostedZoneId: Route 53 hosted zone for jameslittlefield.net (looked up 2026-11-22).
  hostedZoneId: 'Z0464038264LQOD6IZLZ9',
  // amiId: from the SSM parameter /aws/service/ecs/optimized-ami/amazon-linux-2023/recommended/image_id
  // on 2026-11-22 (image al2023-ami-ecs-hvm-2023.0.20261119-kernel-6.1-x86_64).
  // Change it only through a planned instance replacement (see docs/runbooks/patching.md,
  // written later), never as a side effect.
  amiId: 'ami-040d19cc6b35e31c9',
  instanceType: 't3a.medium',
  vpcCidr: '10.20.0.0/16',
  githubOwner: 'musicteachj',
  // githubOwnerId: the owner's numeric GitHub ID. The app deploy roles trust GitHub's immutable
  // OIDC subject, which names the owner and repo by ID (see repoId in lib/apps.ts).
  githubOwnerId: 25810138,
  portfolioBucket: 'jameslittlefield.net',
  // portfolioDistributionId: the CloudFront distribution for the portfolio site (looked up 2026-11-22).
  portfolioDistributionId: 'E1LYCW0Q332784',
  // anomalyMonitorArn: AWS created this Default-Services-Monitor automatically (looked up 2026-11-22),
  // and an account may have only one AWS services monitor, so the baseline subscribes to it
  // instead of creating its own.
  anomalyMonitorArn:
    'arn:aws:ce::572459017185:anomalymonitor/4e312dcd-0e58-47f6-a182-018eed2b1216',
  anthropicRanges: ['160.79.104.0/21', '153.61.208.0/20'],
  monthlyBudgetUsd: 95,
} as const
