import * as cdk from 'aws-cdk-lib'
import { Match, Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import { AppsStack } from '../lib/apps-stack'
import { BaselineStack } from '../lib/baseline-stack'
import { CONFIG } from '../lib/config'
import { PARAM } from '../lib/shared-params'

const env = { account: '111111111111', region: 'us-east-1' }

function build(): { stack: AppsStack; t: Template } {
  const app = new cdk.App()
  const stack = new AppsStack(app, 'TestApps', { env })
  return { stack, t: Template.fromStack(stack) }
}

describe('AppsStack', () => {
  it('builds a two-subnet public VPC with no NAT', () => {
    const { t } = build()
    t.hasResourceProperties('AWS::EC2::VPC', { CidrBlock: '10.20.0.0/16' })
    t.resourceCountIs('AWS::EC2::Subnet', 2)
    t.hasResourceProperties('AWS::EC2::Subnet', { AvailabilityZone: CONFIG.primaryAz, MapPublicIpOnLaunch: true })
    t.hasResourceProperties('AWS::EC2::Subnet', { AvailabilityZone: CONFIG.secondaryAz, MapPublicIpOnLaunch: true })
    t.resourceCountIs('AWS::EC2::NatGateway', 0)
  })

  it('names the cluster portfolio, with Container Insights off', () => {
    const { t } = build()
    t.resourceCountIs('AWS::ECS::Cluster', 1)
    t.hasResourceProperties('AWS::ECS::Cluster', {
      ClusterName: 'portfolio',
      ClusterSettings: [{ Name: 'containerInsights', Value: 'disabled' }],
    })
  })

  it('starts the instance only after the cluster exists', () => {
    const { stack, t } = build()
    const clusterId = stack.getLogicalId(stack.cluster.node.defaultChild as cdk.CfnElement)
    const instances = t.findResources('AWS::EC2::Instance')
    const [instance] = Object.values(instances)
    expect(instance.DependsOn).toContain(clusterId)
  })

  it('reads the alerts topic from SSM and sends every alarm to it', () => {
    const { t } = build()
    // Each app's no-healthy-host, target-5xx, and log-line alarms stay silent until it is live
    // (see app-slot.test.ts).
    const alarms = Object.values(t.findResources('AWS::CloudWatch::Alarm')).filter(
      (a: any) => !/-(no-healthy-host|target-5xx|sandbox-day-limit)$/.test(String(a.Properties.AlarmName)),
    )
    expect(alarms.length).toBe(8)
    const params = t.toJSON().Parameters as Record<string, { Default?: string }>
    const alertsParam = Object.keys(params).find((k) => params[k].Default === PARAM.alertsTopicArn) as string
    for (const a of alarms) {
      expect(JSON.stringify(a.Properties.AlarmActions)).toContain(alertsParam)
      expect(JSON.stringify(a.Properties.OKActions)).toContain(alertsParam)
    }
    expect(alertsParam).toBeDefined()
  })

  it('publishes the VPC CIDR and cluster name for other stacks', () => {
    const { t } = build()
    t.hasResourceProperties('AWS::SSM::Parameter', { Name: PARAM.vpcCidr, Type: 'String', Value: CONFIG.vpcCidr })
    t.hasResourceProperties('AWS::SSM::Parameter', { Name: PARAM.clusterName, Type: 'String', Value: 'portfolio' })
  })

  it('tells James when a scheduled job exits non-zero', () => {
    const { t } = build()
    t.hasResourceProperties('AWS::Events::Rule', {
      Name: 'portfolio-scheduled-job-failed',
      EventPattern: {
        source: ['aws.ecs'],
        'detail-type': ['ECS Task State Change'],
        detail: {
          group: ['scheduled'],
          lastStatus: ['STOPPED'],
          containers: { exitCode: [{ 'anything-but': 0 }] },
        },
      },
      Targets: Match.arrayWith([Match.objectLike({ Arn: Match.anyValue(), InputTransformer: Match.anyValue() })]),
    })
  })

  it('and when one fails to start', () => {
    const { t } = build()
    t.hasResourceProperties('AWS::Events::Rule', {
      Name: 'portfolio-scheduled-job-failed-to-start',
      EventPattern: {
        source: ['aws.ecs'],
        'detail-type': ['ECS Task State Change'],
        detail: { group: ['scheduled'], lastStatus: ['STOPPED'], stopCode: ['TaskFailedToStart'] },
      },
    })
  })

  it('tells James when PostgreSQL stops (a deploy sends one too)', () => {
    const { t } = build()
    t.hasResourceProperties('AWS::Events::Rule', {
      Name: 'portfolio-postgres-stopped',
      EventPattern: {
        source: ['aws.ecs'],
        'detail-type': ['ECS Task State Change'],
        detail: { clusterArn: Match.anyValue(), group: ['service:postgres'], lastStatus: ['STOPPED'] },
      },
      Targets: Match.arrayWith([Match.objectLike({ Arn: Match.anyValue(), InputTransformer: Match.anyValue() })]),
    })
    const [rule] = Object.values(t.findResources('AWS::Events::Rule', { Properties: { Name: 'portfolio-postgres-stopped' } }))
    const text = JSON.stringify((rule as any).Properties.Targets[0].InputTransformer)
    for (const f of ['taskDefinitionArn', 'stoppedReason', 'stopCode', 'containers[0].exitCode']) expect(text).toContain(f)
    expect(text).toContain('Exit code of the first container')
  })

  it('and when the scheduler cannot launch it', () => {
    const { t } = build()
    t.hasResourceProperties('AWS::Scheduler::ScheduleGroup', { Name: 'portfolio-jobs' })
    t.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'portfolio-jobs-target-errors',
      Namespace: 'AWS/Scheduler',
      MetricName: 'TargetErrorCount',
      Dimensions: [{ Name: 'ScheduleGroup', Value: 'portfolio-jobs' }],
      Statistic: 'Sum',
      Period: 300,
      Threshold: 0,
      ComparisonOperator: 'GreaterThanThreshold',
      EvaluationPeriods: 1,
      DatapointsToAlarm: 1,
      TreatMissingData: 'notBreaching',
    })
  })

  it('alarms on load balancer 5xx', () => {
    const { t } = build()
    t.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'portfolio-alb-5xx',
      Namespace: 'AWS/ApplicationELB',
      MetricName: 'HTTPCode_ELB_5XX_Count',
      Dimensions: [{ Name: 'LoadBalancer', Value: Match.anyValue() }],
      Statistic: 'Sum',
      Period: 300,
      Threshold: 10,
      ComparisonOperator: 'GreaterThanOrEqualToThreshold',
      EvaluationPeriods: 2,
      DatapointsToAlarm: 2,
      TreatMissingData: 'notBreaching',
    })
  })

  it('sends the new rules and alarms to the alerts topic', () => {
    const { t } = build()
    const params = t.toJSON().Parameters as Record<string, { Default?: string }>
    const alertsParam = Object.keys(params).find((k) => params[k].Default === PARAM.alertsTopicArn) as string
    for (const name of ['portfolio-scheduled-job-failed', 'portfolio-scheduled-job-failed-to-start', 'portfolio-postgres-stopped']) {
      const [rule] = Object.values(t.findResources('AWS::Events::Rule', { Properties: { Name: name } }))
      expect(JSON.stringify((rule as any).Properties.Targets[0].Arn)).toContain(alertsParam)
    }
    for (const name of ['portfolio-jobs-target-errors', 'portfolio-alb-5xx']) {
      const [alarm] = Object.values(t.findResources('AWS::CloudWatch::Alarm', { Properties: { AlarmName: name } }))
      expect(JSON.stringify((alarm as any).Properties.AlarmActions)).toContain(alertsParam)
      expect(JSON.stringify((alarm as any).Properties.OKActions)).toContain(alertsParam)
    }
  })

  it("lets events.amazonaws.com publish to the topic (the policy lives in the Baseline stack)", () => {
    const app = new cdk.App()
    const baseline = new BaselineStack(app, 'TestBaseline', { env, alertEmail: 'test@example.com' })
    Template.fromStack(baseline).hasResourceProperties('AWS::SNS::TopicPolicy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({ Effect: 'Allow', Action: 'sns:Publish', Principal: { Service: 'events.amazonaws.com' } }),
        ]),
      },
    })
  })

  it('exposes vpc, cluster, server, and alerts', () => {
    const { stack } = build()
    expect(stack.vpc).toBeDefined()
    expect(stack.cluster).toBeDefined()
    expect(stack.server.instance).toBeDefined()
    expect(stack.alerts).toBeDefined()
  })
})
