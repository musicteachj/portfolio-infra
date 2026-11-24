import * as cdk from 'aws-cdk-lib'
import { Match, Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import { CONFIG } from '../lib/config'
import { APPS } from '../lib/apps'
import { LongLivedStack } from '../lib/long-lived-stack'
import { PARAM } from '../lib/shared-params'

const env = { account: '111111111111', region: 'us-east-1' }

function build(apps?: typeof APPS): Template {
  const app = new cdk.App()
  const stack = new LongLivedStack(app, 'TestLongLived', { env, apps })
  return Template.fromStack(stack)
}

describe('LongLivedStack', () => {
  it('issues the wildcard certificate by DNS', () => {
    const t = build()
    t.resourceCountIs('AWS::CertificateManager::Certificate', 1)
    t.hasResourceProperties('AWS::CertificateManager::Certificate', {
      DomainName: `*.${CONFIG.domain}`,
      ValidationMethod: 'DNS',
      DomainValidationOptions: [
        Match.objectLike({
          DomainName: `*.${CONFIG.domain}`,
          HostedZoneId: CONFIG.hostedZoneId,
        }),
      ],
    })
    t.hasResource('AWS::CertificateManager::Certificate', {
      DeletionPolicy: 'Retain',
      UpdateReplacePolicy: 'Retain',
    })
  })

  it('keeps the data volume through anything', () => {
    const t = build()
    t.resourceCountIs('AWS::EC2::Volume', 1)
    t.hasResource('AWS::EC2::Volume', {
      Properties: {
        Size: 20,
        VolumeType: 'gp3',
        Encrypted: true,
        AvailabilityZone: CONFIG.primaryAz,
        Tags: Match.arrayWith([
          { Key: 'Name', Value: 'portfolio-data' },
          { Key: 'portfolio:data', Value: 'true' },
        ]),
      },
      DeletionPolicy: 'Retain',
      UpdateReplacePolicy: 'Retain',
    })
  })

  it('snapshots the data volume daily and keeps 7', () => {
    const t = build()
    t.resourceCountIs('AWS::DLM::LifecyclePolicy', 1)
    t.hasResourceProperties('AWS::DLM::LifecyclePolicy', {
      State: 'ENABLED',
      PolicyDetails: {
        ResourceTypes: ['VOLUME'],
        TargetTags: [{ Key: 'portfolio:data', Value: 'true' }],
        Schedules: [
          Match.objectLike({
            CreateRule: { Interval: 24, IntervalUnit: 'HOURS', Times: ['08:00'] },
            RetainRule: { Count: 7 },
            CopyTags: true,
          }),
        ],
      },
    })
    t.hasResourceProperties('AWS::IAM::Role', {
      AssumeRolePolicyDocument: {
        Statement: [
          Match.objectLike({ Principal: { Service: 'dlm.amazonaws.com' } }),
        ],
      },
      ManagedPolicyArns: [
        Match.objectLike({
          'Fn::Join': ['', Match.arrayWith([Match.stringLikeRegexp('service-role/AWSDataLifecycleManagerServiceRole')])],
        }),
      ],
    })
  })

  it('publishes the certificate and the volume for the other stacks', () => {
    const t = build()
    t.hasResourceProperties('AWS::SSM::Parameter', { Name: PARAM.certificateArn, Type: 'String' })
    t.hasResourceProperties('AWS::SSM::Parameter', { Name: PARAM.dataVolumeId, Type: 'String' })
  })

  it('alarms when a snapshot fails, and says when it clears', () => {
    const t = build()
    const [policyId] = Object.keys(t.findResources('AWS::DLM::LifecyclePolicy'))
    t.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'portfolio-data-snapshot-failed',
      Namespace: 'AWS/EBS',
      MetricName: 'SnapshotsCreateFailed',
      Dimensions: [{ Name: 'DLMPolicyId', Value: { Ref: policyId } }],
      Statistic: 'Sum',
      Period: 3600,
      Threshold: 0,
      ComparisonOperator: 'GreaterThanThreshold',
      EvaluationPeriods: 1,
      TreatMissingData: 'notBreaching',
    })
    const params = t.toJSON().Parameters as Record<string, { Default?: string }>
    const alertsParam = Object.keys(params).find((k) => params[k].Default === PARAM.alertsTopicArn) as string
    expect(alertsParam).toBeDefined()
    const [alarm] = Object.values(t.findResources('AWS::CloudWatch::Alarm')) as any[]
    expect(alarm.Properties.AlarmActions).toEqual([{ Ref: alertsParam }])
    expect(alarm.Properties.OKActions).toEqual([{ Ref: alertsParam }])
  })

  it('keeps every log group at 14 days', () => {
    const groups = Object.values(build().findResources('AWS::Logs::LogGroup')) as any[]
    expect(groups.length).toBeGreaterThan(0)
    for (const g of groups) expect(g.Properties.RetentionInDays).toBe(14)
  })

  it('creates no CloudFormation exports', () => {
    const outputs = (build().toJSON().Outputs ?? {}) as Record<string, { Export?: unknown }>
    expect(Object.values(outputs).filter((o) => o.Export)).toEqual([])
  })

  it('creates no failover pair and reads nothing from Apps while no app is live', () => {
    const t = build(APPS.map((a) => ({ ...a, live: false })))
    t.resourceCountIs('AWS::Route53::RecordSet', 0)
    t.resourceCountIs('AWS::Route53::HealthCheck', 0)
    const json = JSON.stringify(t.toJSON())
    expect(json).not.toContain(PARAM.albDnsName)
    expect(json).not.toContain(PARAM.albZoneId)
  })

  it('creates a pair for each live app and reads the load balancer from SSM', () => {
    const t = build(APPS.map((a) => ({ ...a, live: a.slug === 'packwright' })))
    t.resourceCountIs('AWS::Route53::RecordSet', 2)
    t.resourceCountIs('AWS::Route53::HealthCheck', 1)
    const params = t.toJSON().Parameters as Record<string, { Default?: string }>
    const defaults = Object.values(params).map((p) => p.Default)
    expect(defaults).toContain(PARAM.albDnsName)
    expect(defaults).toContain(PARAM.albZoneId)
  })

  it('hosts the fallback site', () => {
    const t = build()
    t.resourceCountIs('AWS::CloudFront::Distribution', 1)
    t.hasResourceProperties('AWS::SSM::Parameter', { Name: PARAM.fallbackDomain, Type: 'String' })
  })
})
