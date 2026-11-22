import * as cloudfront from 'aws-cdk-lib/aws-cloudfront'
import * as route53 from 'aws-cdk-lib/aws-route53'
import * as targets from 'aws-cdk-lib/aws-route53-targets'
import { Construct } from 'constructs'
import type { AppSpec } from '../apps'
import { CONFIG } from '../config'

export interface FailoverRecordProps {
  zone: route53.IHostedZone
  app: AppSpec
  albDnsName: string
  albZoneId: string
  fallback: cloudfront.IDistribution
}

// One app's DNS: the load balancer while the app's own no-healthy-host alarm is OK,
// the fallback site while it is not (or has no data). Evaluate-target-health stays off
// so only that alarm decides, not the shared load balancer.
export class FailoverRecord extends Construct {
  constructor(scope: Construct, id: string, props: FailoverRecordProps) {
    super(scope, id)
    const { zone, app } = props

    const healthCheck = new route53.CfnHealthCheck(this, 'HealthCheck', {
      healthCheckConfig: {
        type: 'CLOUDWATCH_METRIC',
        alarmIdentifier: { name: `${app.slug}-no-healthy-host`, region: CONFIG.region },
        insufficientDataHealthStatus: 'Unhealthy',
      },
    })

    new route53.CfnRecordSet(this, 'Primary', {
      hostedZoneId: zone.hostedZoneId,
      name: app.host,
      type: 'A',
      failover: 'PRIMARY',
      setIdentifier: `${app.slug}-primary`,
      healthCheckId: healthCheck.ref,
      aliasTarget: {
        dnsName: props.albDnsName,
        hostedZoneId: props.albZoneId,
        evaluateTargetHealth: false,
      },
    })

    new route53.CfnRecordSet(this, 'Secondary', {
      hostedZoneId: zone.hostedZoneId,
      name: app.host,
      type: 'A',
      failover: 'SECONDARY',
      setIdentifier: `${app.slug}-secondary`,
      aliasTarget: {
        dnsName: props.fallback.distributionDomainName,
        hostedZoneId: targets.CloudFrontTarget.CLOUDFRONT_ZONE_ID,
        evaluateTargetHealth: false,
      },
    })
  }
}
