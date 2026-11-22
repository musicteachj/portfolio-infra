import * as cdk from 'aws-cdk-lib'
import { Match, Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import { CONFIG } from '../lib/config'
import { LongLivedStack } from '../lib/long-lived-stack'
import { PARAM } from '../lib/shared-params'

const env = { account: '111111111111', region: 'us-east-1' }

function build(): Template {
  const app = new cdk.App()
  const stack = new LongLivedStack(app, 'TestLongLived', { env })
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

  it('creates no CloudFormation exports', () => {
    const outputs = (build().toJSON().Outputs ?? {}) as Record<string, { Export?: unknown }>
    expect(Object.values(outputs).filter((o) => o.Export)).toEqual([])
  })
})
