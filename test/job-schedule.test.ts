import * as cdk from 'aws-cdk-lib'
import { Template } from 'aws-cdk-lib/assertions'
import { beforeAll, describe, expect, it } from 'vitest'
import { APPS } from '../lib/apps'
import type { AppSpec } from '../lib/apps'
import { AppsStack } from '../lib/apps-stack'

const ACCOUNT = '111111111111'
const env = { account: ACCOUNT, region: 'us-east-1' }

function build(apps: readonly AppSpec[]): { stack: AppsStack; t: Template } {
  const stack = new AppsStack(new cdk.App(), 'TestApps', { env, apps })
  return { stack, t: Template.fromStack(stack) }
}

const openDoorLive = APPS.map((a) => ({ ...a, live: a.slug === 'opendoor' }))

let stack: AppsStack
let t: Template

beforeAll(() => {
  ;({ stack, t } = build(openDoorLive))
})

function schedules(template: Template = t): any[] {
  return Object.values(template.findResources('AWS::Scheduler::Schedule'))
}

function role(name: string): Record<string, any> {
  const roles = Object.values(t.findResources('AWS::IAM::Role', { Properties: { RoleName: name } }))
  expect(roles).toHaveLength(1)
  return (roles[0] as any).Properties
}

function statements(name: string): any[] {
  return (role(name).Policies ?? []).flatMap((p: any) => p.PolicyDocument.Statement)
}

describe('JobSchedule', () => {
  it("runs each live app's cleanup hourly on the cluster", () => {
    const [schedule] = schedules()
    const p = schedule.Properties
    expect(schedules()).toHaveLength(1)
    expect(p.Name).toBe('opendoor-cleanup')
    expect(p.GroupName).toBe('portfolio-jobs')
    expect(p.ScheduleExpression).toBe('rate(1 hour)')
    expect(p.State).toBe('ENABLED')
    expect(p.FlexibleTimeWindow).toEqual({ Mode: 'OFF' })
    expect(JSON.stringify(stack.resolve(stack.cluster.clusterArn))).toBe(JSON.stringify(p.Target.Arn))

    const ecsParams = p.Target.EcsParameters
    expect(ecsParams.LaunchType).toBe('EC2')
    expect(ecsParams.Group).toBe('scheduled')
    expect(ecsParams.TaskCount).toBe(1)

    // The revision is read from the String parameter that deploy.sh writes.
    const params = t.toJSON().Parameters as Record<string, { Type: string; Default?: string }>
    const revisionParam = Object.keys(params).find((k) => params[k].Default === '/portfolio/opendoor/cleanup-revision') as string
    expect(revisionParam).toBeDefined()
    expect(params[revisionParam].Type).toBe('AWS::SSM::Parameter::Value<String>')
    expect(ecsParams.TaskDefinitionArn).toEqual({
      'Fn::Join': [
        '',
        [`arn:aws:ecs:us-east-1:${ACCOUNT}:task-definition/opendoor-cleanup:`, { Ref: revisionParam }],
      ],
    })
  })

  it('never runs the bare family', () => {
    expect(schedules().length).toBeGreaterThan(0)
    for (const s of schedules()) {
      const arn = JSON.stringify(s.Properties.Target.EcsParameters.TaskDefinitionArn)
      // A pinned ARN has ":" after the family and then the parameter reference.
      expect(arn).toMatch(/task-definition\/[a-z]+-cleanup:"/)
      expect(arn).toContain('"Ref"')
      expect(arn).not.toMatch(/task-definition\/[a-z]+-cleanup"/)
    }
  })

  it('has no schedule until the app is live', () => {
    const { t: none } = build(APPS.map((a) => ({ ...a, live: false })))
    expect(schedules(none)).toHaveLength(0)
    // Compare names, not text: "portfolio-jobs" contains "folio-".
    expect(schedules().map((s) => s.Properties.Name)).toEqual(['opendoor-cleanup'])
  })

  it('creates a schedule for each live app with a job', () => {
    const { t: all } = build(APPS.map((a) => ({ ...a, live: true })))
    const names = schedules(all).map((s) => s.Properties.Name).sort()
    expect(names).toEqual(['folio-cleanup', 'opendoor-cleanup', 'resumeiq-cleanup'])
  })

  it("lets each deploy role write only its own revision parameters", () => {
    const ssmStatements = statements('opendoor-deploy').filter((s) =>
      ([] as string[]).concat(s.Action).some((a) => a.startsWith('ssm:')),
    )
    expect(ssmStatements).toHaveLength(1)
    expect(ssmStatements[0].Effect).toBe('Allow')
    expect(ssmStatements[0].Action).toBe('ssm:PutParameter')
    expect(ssmStatements[0].Resource).toBe(`arn:aws:ssm:us-east-1:${ACCOUNT}:parameter/portfolio/opendoor/cleanup-revision`)
    for (const slug of ['resumeiq', 'folio']) {
      const own = statements(`${slug}-deploy`).filter((s) => ([] as string[]).concat(s.Action).includes('ssm:PutParameter'))
      expect(own.map((s) => s.Resource)).toEqual([
        `arn:aws:ssm:us-east-1:${ACCOUNT}:parameter/portfolio/${slug}/cleanup-revision`,
      ])
    }
    // Packwright has no job, so nothing to write.
    const packwright = statements('packwright-deploy').filter((s) =>
      ([] as string[]).concat(s.Action).some((a) => a.startsWith('ssm:')),
    )
    expect(packwright).toHaveLength(0)
  })

  it('may run only its own job', () => {
    const [schedule] = schedules()
    const roleLogicalId = schedule.Properties.Target.RoleArn['Fn::GetAtt'][0]
    const scheduleRole = (t.findResources('AWS::IAM::Role') as any)[roleLogicalId].Properties
    expect(scheduleRole.Policies).toHaveLength(1)
    const stmts = scheduleRole.Policies[0].PolicyDocument.Statement as any[]
    expect(stmts).toHaveLength(2)

    const run = stmts.find((s) => s.Action === 'ecs:RunTask')
    expect(run.Effect).toBe('Allow')
    expect(run.Resource).toBe(`arn:aws:ecs:us-east-1:${ACCOUNT}:task-definition/opendoor-cleanup:*`)
    expect(JSON.stringify(run.Condition)).toBe(
      JSON.stringify({ ArnEquals: { 'ecs:cluster': stack.resolve(stack.cluster.clusterArn) } }),
    )

    const pass = stmts.find((s) => s.Action === 'iam:PassRole')
    expect(pass.Effect).toBe('Allow')
    const roleId = (name: string) =>
      Object.keys(t.findResources('AWS::IAM::Role', { Properties: { RoleName: name } }))[0]
    expect(pass.Resource).toEqual([
      { 'Fn::GetAtt': [roleId('opendoor-execution'), 'Arn'] },
      { 'Fn::GetAtt': [roleId('opendoor-task'), 'Arn'] },
    ])

    // Only the scheduler, acting for this account, can assume it.
    const trust = scheduleRole.AssumeRolePolicyDocument.Statement[0]
    expect(trust.Principal).toEqual({ Service: 'scheduler.amazonaws.com' })
    expect(trust.Condition).toEqual({
      StringEquals: { 'aws:SourceAccount': ACCOUNT },
      ArnEquals: { 'aws:SourceArn': `arn:aws:scheduler:us-east-1:${ACCOUNT}:schedule/portfolio-jobs/opendoor-cleanup` },
    })
    expect(pass.Condition).toEqual({ StringEquals: { 'iam:PassedToService': 'ecs-tasks.amazonaws.com' } })
  })

  it("Packwright has no scheduled job", () => {
    const { t: pw } = build(APPS.map((a) => ({ ...a, live: a.slug === 'packwright' })))
    expect(schedules(pw)).toHaveLength(0)
  })
})
