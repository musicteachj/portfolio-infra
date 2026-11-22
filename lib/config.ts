export const CONFIG = {
  region: 'us-east-1',
  primaryAz: 'us-east-1a', // the server and the data volume; confirmed in Task 2
  secondaryAz: 'us-east-1b', // the ALB's second subnet only
  domain: 'jameslittlefield.net',
  // The three empty strings below are filled in Task 2 from the account.
  hostedZoneId: '',
  amiId: '', // ECS-optimized AL2023, x86_64
  instanceType: 't3a.medium',
  vpcCidr: '10.20.0.0/16',
  githubOwner: 'musicteachj',
  portfolioBucket: 'jameslittlefield.net',
  portfolioDistributionId: '',
  anthropicRanges: ['160.79.104.0/21', '153.61.208.0/20'],
  monthlyBudgetUsd: 95,
} as const
