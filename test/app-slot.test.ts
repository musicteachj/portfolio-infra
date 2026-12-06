import * as cdk from 'aws-cdk-lib'
import { Match, Template } from 'aws-cdk-lib/assertions'
import * as ec2 from 'aws-cdk-lib/aws-ec2'
import * as ecs from 'aws-cdk-lib/aws-ecs'
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2'
import * as sns from 'aws-cdk-lib/aws-sns'
import { beforeAll, describe, expect, it } from 'vitest'
import { APPS } from '../lib/apps'
import type { AppSpec } from '../lib/apps'
import { AppsStack } from '../lib/apps-stack'
import { AppSlot } from '../lib/constructs/app-slot'

const ACCOUNT = '111111111111'
const env = { account: ACCOUNT, region: 'us-east-1' }
const OIDC = `arn:aws:iam::${ACCOUNT}:oidc-provider/token.actions.githubusercontent.com`

let stack: AppsStack
let t: Template

beforeAll(() => {
  const app = new cdk.App()
  stack = new AppsStack(app, 'TestApps', { env })
  t = Template.fromStack(stack)
})

// Resolve a CDK token (Ref, Fn::GetAtt, Fn::Join) to a readable string for matching.
function render(value: any): string {
  return JSON.stringify(stack.resolve(value))
}

function role(name: string): Record<string, any> {
  const roles = Object.values(t.findResources('AWS::IAM::Role', { Properties: { RoleName: name } }))
  expect(roles).toHaveLength(1)
  return (roles[0] as any).Properties
}

function inlinePolicies(name: string): any[] {
  return role(name).Policies ?? []
}

function statements(name: string): any[] {
  return inlinePolicies(name).flatMap((p) => p.PolicyDocument.Statement)
}

function stmtFor(name: string, action: string): any {
  const found = statements(name).filter((s) => s.Effect !== 'Deny' && [].concat(s.Action).includes(action as never))
  expect(found, `${action} on ${name}`).toHaveLength(1)
  return found[0]
}

function resources(s: any): string[] {
  return ([] as any[]).concat(s.Resource).map((r) => JSON.stringify(r))
}

// "portfolio" contains "folio", so a substring search for slugs would false-positive on the
// cluster name, the portfolio/<slug> repository prefix and /portfolio/ paths. Match a slug only
// as a whole token: bounded by a non-letter or the start/end of the string on both sides.
// "portfolio" never matches "folio" because the preceding character is a letter ("t").
function slugsMentioned(text: string): string[] {
  return APPS.map((a) => a.slug).filter((slug) => new RegExp(`(^|[^a-z0-9])${slug}([^a-z0-9]|$)`).test(text))
}

function logicalId(type: string, props: Record<string, unknown>): string {
  const ids = Object.keys(t.findResources(type, { Properties: props }))
  expect(ids, `${type} ${JSON.stringify(props)}`).toHaveLength(1)
  return ids[0]!
}

function arnOf(type: string, props: Record<string, unknown>): any {
  return { 'Fn::GetAtt': [logicalId(type, props), 'Arn'] }
}

function packwright(): AppSpec {
  return APPS.find((a) => a.slug === 'packwright')!
}

describe('AppSlot', () => {
  it('keeps the last five images and scans each push', () => {
    t.hasResourceProperties('AWS::ECR::Repository', {
      RepositoryName: 'portfolio/packwright',
      ImageScanningConfiguration: { ScanOnPush: true },
      LifecyclePolicy: { LifecyclePolicyText: Match.stringLikeRegexp('"countNumber":5') },
    })
  })

  it('routes only its own host to its own target group', () => {
    const rules = Object.values(
      t.findResources('AWS::ElasticLoadBalancingV2::ListenerRule', { Properties: { Priority: 20 } }),
    ) as any[]
    expect(rules).toHaveLength(1)
    const props = rules[0].Properties
    expect(props.Conditions).toEqual([
      { Field: 'host-header', HostHeaderConfig: { Values: ['packwright.jameslittlefield.net'] } },
    ])
    expect(props.Actions).toHaveLength(1)
    expect(props.Actions[0].Type).toBe('forward')
    const groups = t.findResources('AWS::ElasticLoadBalancingV2::TargetGroup', {
      Properties: { Name: 'packwright' },
    })
    expect(Object.keys(groups)).toHaveLength(1)
    expect(props.Actions[0].TargetGroupArn).toEqual({ Ref: Object.keys(groups)[0] })

    t.hasResourceProperties('AWS::ElasticLoadBalancingV2::TargetGroup', {
      Name: 'packwright',
      TargetType: 'instance',
      Protocol: 'HTTP',
      Port: 3000,
      HealthCheckPath: '/health/live',
      HealthCheckIntervalSeconds: 15,
      HealthCheckTimeoutSeconds: 5,
      HealthyThresholdCount: 2,
      UnhealthyThresholdCount: 3,
      Matcher: { HttpCode: '200' },
      TargetGroupAttributes: Match.arrayWith([{ Key: 'deregistration_delay.timeout_seconds', Value: '90' }]),
    })
    const g = Object.values(groups)[0] as any
    expect(g.Properties.Targets).toBeUndefined()
  })

  it('waits 120 seconds to deregister Resume IQ and 90 for Open Door', () => {
    t.hasResourceProperties('AWS::ElasticLoadBalancingV2::TargetGroup', {
      Name: 'resumeiq',
      TargetGroupAttributes: Match.arrayWith([{ Key: 'deregistration_delay.timeout_seconds', Value: '120' }]),
    })
    t.hasResourceProperties('AWS::ElasticLoadBalancingV2::TargetGroup', {
      Name: 'opendoor',
      Port: 8000,
      HealthCheckPath: '/api/v1/health/live',
      TargetGroupAttributes: Match.arrayWith([{ Key: 'deregistration_delay.timeout_seconds', Value: '90' }]),
    })
    t.hasResourceProperties('AWS::ElasticLoadBalancingV2::ListenerRule', {
      Priority: 10,
      Conditions: [{ Field: 'host-header', HostHeaderConfig: { Values: ['opendoor.jameslittlefield.net'] } }],
    })
  })

  it('reads only its own secrets', () => {
    expect(inlinePolicies('packwright-execution')).toHaveLength(1)
    const s = stmtFor('packwright-execution', 'ssm:GetParameters')
    expect(s.Effect).toBe('Allow')
    expect(s.Resource).toBe(`arn:aws:ssm:us-east-1:${ACCOUNT}:parameter/portfolio/packwright/*`)
    expect(role('packwright-task').Policies).toBeUndefined()
    expect(role('packwright-task').ManagedPolicyArns).toBeUndefined()
    expect(Object.values(t.findResources('AWS::IAM::Policy')).filter((p: any) =>
      JSON.stringify(p.Properties.Roles).includes('packwright-task'),
    )).toHaveLength(0)
  })

  it('pulls only its own image and writes only its own logs', () => {
    const exec = role('packwright-execution')
    expect(exec.ManagedPolicyArns).toBeUndefined()
    expect(exec.AssumeRolePolicyDocument.Statement[0].Principal).toEqual({ Service: 'ecs-tasks.amazonaws.com' })
    expect(exec.AssumeRolePolicyDocument.Statement[0].Condition).toEqual({
      StringEquals: { 'aws:SourceAccount': ACCOUNT },
    })
    expect(role('packwright-task').AssumeRolePolicyDocument.Statement[0].Condition).toEqual({
      StringEquals: { 'aws:SourceAccount': ACCOUNT },
    })
    expect(resources(stmtFor('packwright-execution', 'ecr:GetAuthorizationToken'))).toEqual(['"*"'])
    const pull = stmtFor('packwright-execution', 'ecr:BatchGetImage')
    expect(pull.Action).toEqual(['ecr:BatchGetImage', 'ecr:GetDownloadUrlForLayer'])
    expect(pull.Resource).toEqual(arnOf('AWS::ECR::Repository', { RepositoryName: 'portfolio/packwright' }))
    const logsStmt = stmtFor('packwright-execution', 'logs:PutLogEvents')
    expect(logsStmt.Action).toEqual(['logs:CreateLogStream', 'logs:PutLogEvents'])
    expect(logsStmt.Resource).toEqual(arnOf('AWS::Logs::LogGroup', { LogGroupName: '/portfolio/packwright' }))
  })

  it("deploys only from its own repo's production environment", () => {
    const trust = role('packwright-deploy').AssumeRolePolicyDocument.Statement[0]
    expect(trust.Action).toBe('sts:AssumeRoleWithWebIdentity')
    expect(trust.Principal).toEqual({ Federated: OIDC })
    expect(trust.Condition).toEqual({
      StringEquals: {
        'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
        'token.actions.githubusercontent.com:sub': 'repo:musicteachj@25810138/packwright@1341196483:environment:production',
      },
    })
    expect(role('packwright-deploy').MaxSessionDuration).toBe(3600)
  })

  it('trusts each app only through its own immutable subject, never the name-based form', () => {
    const expected: Record<string, string> = {
      opendoor: 'repo:musicteachj@25810138/open-door@1396637807:environment:production',
      packwright: 'repo:musicteachj@25810138/packwright@1341196483:environment:production',
      resumeiq: 'repo:musicteachj@25810138/smart-resume-builder@1107835365:environment:production',
      folio: 'repo:musicteachj@25810138/brand-content-studio@1277403684:environment:production',
    }
    expect(APPS.map((a) => a.slug).sort()).toEqual(Object.keys(expected).sort())
    for (const [slug, sub] of Object.entries(expected)) {
      const cond = role(`${slug}-deploy`).AssumeRolePolicyDocument.Statement[0].Condition
      expect(cond.StringEquals['token.actions.githubusercontent.com:sub']).toBe(sub)
      expect(JSON.stringify(cond)).not.toContain('repo:musicteachj/')
    }
  })

  it("touches nothing of another app's", () => {
    const name = 'packwright-deploy'
    expect(inlinePolicies(name)).toHaveLength(1)
    expect(role(name).ManagedPolicyArns).toBeUndefined()

    expect(resources(stmtFor(name, 'ecr:GetAuthorizationToken'))).toEqual(['"*"'])

    const push = stmtFor(name, 'ecr:PutImage')
    expect(push.Action).toEqual([
      'ecr:BatchCheckLayerAvailability',
      'ecr:InitiateLayerUpload',
      'ecr:UploadLayerPart',
      'ecr:CompleteLayerUpload',
      'ecr:PutImage',
      'ecr:BatchGetImage',
      'ecr:GetDownloadUrlForLayer',
      'ecr:DescribeImages',
    ])
    expect(push.Resource).toEqual(arnOf('AWS::ECR::Repository', { RepositoryName: 'portfolio/packwright' }))

    const reg = stmtFor(name, 'ecs:RegisterTaskDefinition')
    expect(reg.Action).toEqual(['ecs:RegisterTaskDefinition', 'ecs:DescribeTaskDefinition'])
    expect(reg.Resource).toBe('*')

    const deny = statements(name).filter((s) => s.Effect === 'Deny')
    expect(deny).toHaveLength(1)
    expect(deny[0].Action).toBe('ecs:RegisterTaskDefinition')
    expect(deny[0].Resource).toBe('*')
    expect(deny[0].Condition).toEqual({ StringEquals: { 'ecs:privileged': 'true' } })

    const pass = stmtFor(name, 'iam:PassRole')
    expect(pass.Condition).toEqual({ StringEquals: { 'iam:PassedToService': 'ecs-tasks.amazonaws.com' } })
    // The two roles are exactly the execution and task roles.
    expect(pass.Resource).toEqual([
      arnOf('AWS::IAM::Role', { RoleName: 'packwright-execution' }),
      arnOf('AWS::IAM::Role', { RoleName: 'packwright-task' }),
    ])

    const service = stmtFor(name, 'ecs:UpdateService')
    expect(service.Action).toEqual(['ecs:CreateService', 'ecs:UpdateService'])
    expect(service.Resource).toBe(`arn:aws:ecs:us-east-1:${ACCOUNT}:service/portfolio/packwright`)
    expect(service.Condition).toEqual({
      ArnLike: { 'ecs:task-definition': `arn:aws:ecs:us-east-1:${ACCOUNT}:task-definition/packwright-*` },
    })

    const describe = stmtFor(name, 'ecs:DescribeServices')
    expect(describe.Action).toBe('ecs:DescribeServices')
    expect(describe.Resource).toBe(`arn:aws:ecs:us-east-1:${ACCOUNT}:service/portfolio/packwright`)
    expect(describe.Condition).toBeUndefined()

    const run = stmtFor(name, 'ecs:RunTask')
    expect(run.Resource).toBe(`arn:aws:ecs:us-east-1:${ACCOUNT}:task-definition/packwright-*`)
    expect(run.Condition).toEqual({ ArnEquals: { 'ecs:cluster': stack.resolve(stack.cluster.clusterArn) } })

    expect(stmtFor(name, 'ecs:DescribeTasks').Resource).toBe(`arn:aws:ecs:us-east-1:${ACCOUNT}:task/portfolio/*`)

    const logEvents = stmtFor(name, 'logs:GetLogEvents')
    expect(logEvents.Resource).toBe(`arn:aws:logs:us-east-1:${ACCOUNT}:log-group:/portfolio/packwright:log-stream:*`)
  })

  it('never lets one deploy role mention another app', () => {
    // Slugs are matched as whole tokens (see slugsMentioned), not as substrings.
    // Logical IDs of the app's own resources (Slot<slug>...) are checked separately, since they
    // have no token boundary: every Fn::GetAtt or Ref in a deploy policy must be this slot's, or the shared cluster's.
    for (const app of APPS) {
      const doc = JSON.stringify(stack.resolve(statements(`${app.slug}-deploy`)))
      const ids = [...doc.matchAll(/"(?:Fn::GetAtt":\["|Ref":")([A-Za-z0-9]+)"/g)].map((m) => m[1]!)
      for (const id of ids) expect(id.startsWith(`Slot${app.slug}`) || id.startsWith('Cluster'), `${app.slug} references ${id}`).toBe(true)
      const others = slugsMentioned(doc).filter((s) => s !== app.slug)
      expect(others, `${app.slug} deploy role`).toEqual([])
    }
    // Negative check: the helper does catch a real cross-app reference...
    const fabricated = JSON.stringify([{ Resource: 'arn:aws:ecs:us-east-1:1:service/portfolio/opendoor' }])
    expect(slugsMentioned(fabricated)).toEqual(['opendoor'])
    // ...and does not mistake the word "portfolio" for the folio app.
    expect(slugsMentioned('arn:aws:ecs:us-east-1:1:service/portfolio/packwright')).toEqual(['packwright'])
    expect(slugsMentioned('/portfolio/packwright:log-stream:*')).not.toContain('folio')
  })

  it('alarms when it has no healthy host, but only emails once live', () => {
    const noneLive = Template.fromStack(
      new AppsStack(new cdk.App(), 'NoneLive', { env, apps: APPS.map((a) => ({ ...a, live: false })) }),
    )
    const alarms = Object.values(
      noneLive.findResources('AWS::CloudWatch::Alarm', { Properties: { AlarmName: 'packwright-no-healthy-host' } }),
    ) as any[]
    expect(alarms).toHaveLength(1)
    const p = alarms[0].Properties
    expect(p).toMatchObject({
      Namespace: 'AWS/ApplicationELB',
      MetricName: 'HealthyHostCount',
      Statistic: 'Minimum',
      Period: 60,
      EvaluationPeriods: 2,
      DatapointsToAlarm: 2,
      ComparisonOperator: 'LessThanThreshold',
      Threshold: 1,
      TreatMissingData: 'breaching',
    })
    expect(p.Dimensions.map((d: any) => d.Name).sort()).toEqual(['LoadBalancer', 'TargetGroup'])
    expect(p.AlarmActions).toBeUndefined()
  })

  it('emails the alerts topic once live', () => {
    const s = new cdk.Stack(new cdk.App(), 'Live', { env })
    const vpc = new ec2.Vpc(s, 'Vpc')
    const cluster = new ecs.Cluster(s, 'Cluster', { vpc, clusterName: 'portfolio' })
    const alb = new elbv2.ApplicationLoadBalancer(s, 'Alb', { vpc })
    const listener = alb.addListener('L', { protocol: elbv2.ApplicationProtocol.HTTP, defaultAction: elbv2.ListenerAction.fixedResponse(404) })
    const alerts = new sns.Topic(s, 'Alerts')
    new AppSlot(s, 'Slot', {
      app: { ...packwright(), live: true },
      cluster,
      vpc,
      listener,
      alerts,
      oidcProviderArn: OIDC,
    })
    const live = Template.fromStack(s)
    for (const name of ['packwright-no-healthy-host', 'packwright-target-5xx']) {
      live.hasResourceProperties('AWS::CloudWatch::Alarm', {
        AlarmName: name,
        AlarmActions: [{ Ref: Match.stringLikeRegexp('^Alerts') }],
      })
    }
  })

  it("alarms on a run of the app's own 5xx answers, but only emails once live", () => {
    const noneLive = Template.fromStack(
      new AppsStack(new cdk.App(), 'NoneLive', { env, apps: APPS.map((a) => ({ ...a, live: false })) }),
    )
    for (const app of APPS) {
      const alarms = Object.values(
        noneLive.findResources('AWS::CloudWatch::Alarm', { Properties: { AlarmName: `${app.slug}-target-5xx` } }),
      ) as any[]
      expect(alarms).toHaveLength(1)
      const p = alarms[0].Properties
      expect(p).toMatchObject({
        Namespace: 'AWS/ApplicationELB',
        MetricName: 'HTTPCode_Target_5XX_Count',
        Statistic: 'Sum',
        Period: 300,
        EvaluationPeriods: 2,
        DatapointsToAlarm: 2,
        ComparisonOperator: 'GreaterThanOrEqualToThreshold',
        Threshold: 10,
        TreatMissingData: 'notBreaching',
      })
      // Per app: the target group, not the whole load balancer.
      expect(p.Dimensions.map((d: any) => d.Name).sort()).toEqual(['LoadBalancer', 'TargetGroup'])
      expect(p.AlarmActions).toBeUndefined()
    }
  })

  it("alarms on Open Door's day-limit log line, matched word for word, but only emails once live", () => {
    const noneLive = Template.fromStack(
      new AppsStack(new cdk.App(), 'NoneLive', { env, apps: APPS.map((a) => ({ ...a, live: false })) }),
    )
    noneLive.hasResourceProperties('AWS::Logs::MetricFilter', {
      LogGroupName: Match.objectLike({ Ref: Match.stringLikeRegexp('LogGroup') }),
      FilterPattern: '{ $.message = "Sandbox day limit reached" }',
      MetricTransformations: [
        { MetricNamespace: 'Portfolio/opendoor', MetricName: 'SandboxDayLimit', MetricValue: '1' },
      ],
    })
    noneLive.resourceCountIs('AWS::Logs::MetricFilter', 1)
    const alarms = Object.values(
      noneLive.findResources('AWS::CloudWatch::Alarm', { Properties: { AlarmName: 'opendoor-sandbox-day-limit' } }),
    ) as any[]
    expect(alarms).toHaveLength(1)
    expect(alarms[0].Properties).toMatchObject({
      Namespace: 'Portfolio/opendoor',
      MetricName: 'SandboxDayLimit',
      Statistic: 'Sum',
      Period: 300,
      EvaluationPeriods: 1,
      ComparisonOperator: 'GreaterThanOrEqualToThreshold',
      Threshold: 1,
      TreatMissingData: 'notBreaching',
    })
    expect(alarms[0].Properties.AlarmActions).toBeUndefined()

    t.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'opendoor-sandbox-day-limit',
      AlarmActions: Match.anyValue(),
    })
  })

  it('keeps logs 14 days', () => {
    t.hasResourceProperties('AWS::Logs::LogGroup', { LogGroupName: '/portfolio/packwright', RetentionInDays: 14 })
  })
})
