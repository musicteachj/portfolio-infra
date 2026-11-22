// SSM parameter names shared between stacks. A stack reads another's value with
// ssm.StringParameter.valueForStringParameter(this, PARAM.x), which resolves at
// deploy time and creates no CloudFormation export.
export const PARAM = {
  alertsTopicArn: '/portfolio/infra/alerts-topic-arn', // Baseline
  certificateArn: '/portfolio/infra/certificate-arn', // LongLived
  dataVolumeId: '/portfolio/infra/data-volume-id', // LongLived
  fallbackDomain: '/portfolio/infra/fallback-domain', // LongLived
  albDnsName: '/portfolio/infra/alb-dns-name', // Apps
  albZoneId: '/portfolio/infra/alb-canonical-zone-id', // Apps
  vpcCidr: '/portfolio/infra/vpc-cidr', // Apps
  clusterName: '/portfolio/infra/cluster-name', // Apps
} as const
