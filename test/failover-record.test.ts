import * as cdk from 'aws-cdk-lib'
import * as acm from 'aws-cdk-lib/aws-certificatemanager'
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront'
import * as route53 from 'aws-cdk-lib/aws-route53'
import { Match, Template } from 'aws-cdk-lib/assertions'
import { beforeAll, describe, expect, it } from 'vitest'
import { APPS } from '../lib/apps'
import { CONFIG } from '../lib/config'
import { FailoverRecord } from '../lib/constructs/failover-record'

const env = { account: '111111111111', region: 'us-east-1' }
const packwright = APPS.find((a) => a.slug === 'packwright')!
let t: Template

beforeAll(() => {
  const app = new cdk.App()
  const stack = new cdk.Stack(app, 'TestFailover', { env })
  const zone = route53.HostedZone.fromHostedZoneAttributes(stack, 'Zone', {
    hostedZoneId: CONFIG.hostedZoneId,
    zoneName: CONFIG.domain,
  })
  const fallback = cloudfront.Distribution.fromDistributionAttributes(stack, 'Fb', {
    distributionId: 'EFALLBACK',
    domainName: 'dfallback.cloudfront.net',
  })
  void acm
  new FailoverRecord(stack, 'Pair', {
    zone,
    app: packwright,
    albDnsName: 'my-alb-123.us-east-1.elb.amazonaws.com',
    albZoneId: 'Z35SXDOTRQ7X7K',
    fallback,
  })
  t = Template.fromStack(stack)
})

describe('FailoverRecord', () => {
  it('pairs a primary on the load balancer with a secondary on CloudFront', () => {
    t.resourceCountIs('AWS::Route53::RecordSet', 2)
    t.hasResourceProperties('AWS::Route53::RecordSet', {
      Name: packwright.host,
      Type: 'A',
      HostedZoneId: CONFIG.hostedZoneId,
      Failover: 'PRIMARY',
      SetIdentifier: 'packwright-primary',
      AliasTarget: {
        DNSName: 'my-alb-123.us-east-1.elb.amazonaws.com',
        HostedZoneId: 'Z35SXDOTRQ7X7K',
        EvaluateTargetHealth: false,
      },
      HealthCheckId: Match.anyValue(),
    })
    t.hasResourceProperties('AWS::Route53::RecordSet', {
      Name: packwright.host,
      Type: 'A',
      Failover: 'SECONDARY',
      SetIdentifier: 'packwright-secondary',
      AliasTarget: {
        DNSName: 'dfallback.cloudfront.net',
        HostedZoneId: 'Z2FDTNDATAQYW2',
        EvaluateTargetHealth: false,
      },
    })
  })

  it("fails over on that app's own alarm only", () => {
    t.resourceCountIs('AWS::Route53::HealthCheck', 1)
    t.hasResourceProperties('AWS::Route53::HealthCheck', {
      HealthCheckConfig: {
        Type: 'CLOUDWATCH_METRIC',
        AlarmIdentifier: { Name: 'packwright-no-healthy-host', Region: 'us-east-1' },
        InsufficientDataHealthStatus: 'Unhealthy',
      },
    })
    const checks = Object.keys(t.findResources('AWS::Route53::HealthCheck'))
    const primary = Object.values(
      t.findResources('AWS::Route53::RecordSet', { Properties: { Failover: 'PRIMARY' } }),
    )[0] as any
    expect(primary.Properties.HealthCheckId).toEqual({ Ref: checks[0] })
  })
})
