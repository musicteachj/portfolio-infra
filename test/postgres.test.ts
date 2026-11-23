import * as cdk from 'aws-cdk-lib'
import { Template } from 'aws-cdk-lib/assertions'
import { beforeAll, describe, expect, it } from 'vitest'
import { AppsStack } from '../lib/apps-stack'

const env = { account: '111111111111', region: 'us-east-1' }

let t: Template

beforeAll(() => {
  const app = new cdk.App()
  t = Template.fromStack(new AppsStack(app, 'TestApps', { env }))
})

function taskDef(): Record<string, any> {
  const defs = Object.values(t.findResources('AWS::ECS::TaskDefinition', { Properties: { Family: 'postgres' } }))
  expect(defs).toHaveLength(1)
  return (defs[0] as any).Properties
}

function container(): Record<string, any> {
  return taskDef().ContainerDefinitions[0]
}

describe('Postgres', () => {
  it('listens only on the Docker bridge', () => {
    expect(taskDef().NetworkMode).toBe('host')
    expect(container().Command).toContain('listen_addresses=172.17.0.1')
  })

  it('never runs two copies on one data folder', () => {
    t.hasResourceProperties('AWS::ECS::Service', {
      ServiceName: 'postgres',
      LaunchType: 'EC2',
      DesiredCount: 1,
      SchedulingStrategy: 'REPLICA',
      DeploymentConfiguration: {
        MinimumHealthyPercent: 0,
        MaximumPercent: 100,
      },
    })
  })

  it('waits for the server to join instead of tripping a circuit breaker', () => {
    t.hasResourceProperties('AWS::ECS::Service', {
      DeploymentConfiguration: {
        DeploymentCircuitBreaker: { Enable: false, Rollback: false },
      },
    })
  })

  it('runs only where the data volume is mounted', () => {
    t.hasResourceProperties('AWS::ECS::Service', {
      PlacementConstraints: [{ Type: 'memberOf', Expression: 'attribute:data-mounted == true' }],
    })
  })

  it('waits for the server so the agent can place the task', () => {
    const services = t.findResources('AWS::ECS::Service')
    const [svc] = Object.values(services) as any[]
    const instances = Object.keys(t.findResources('AWS::EC2::Instance'))
    expect(svc.DependsOn).toEqual(expect.arrayContaining(instances))
  })

  it('keeps its data on the retained volume', () => {
    expect(taskDef().Volumes).toEqual([{ Name: 'pgdata', Host: { SourcePath: '/data/postgres' } }])
    expect(container().MountPoints).toEqual([
      { ContainerPath: '/var/lib/postgresql/data', ReadOnly: false, SourceVolume: 'pgdata' },
    ])
  })

  it('takes its password from SSM, never from plain environment', () => {
    const secrets = container().Secrets as { Name: string; ValueFrom: unknown }[]
    const pw = secrets.find((s) => s.Name === 'POSTGRES_PASSWORD')
    expect(JSON.stringify(pw?.ValueFrom)).toMatch(/parameter\/portfolio\/postgres\/superuser-password"/)
    for (const e of container().Environment as { Name: string }[]) expect(e.Name).not.toMatch(/PASSWORD/)
  })

  it('lets the execution role read only that one parameter', () => {
    const policies = Object.values(t.findResources('AWS::IAM::Policy')) as any[]
    const statements = policies
      .flatMap((p) => p.Properties.PolicyDocument.Statement)
      .filter((s: any) => s.Effect === 'Allow' && JSON.stringify(s.Action).includes('ssm:GetParameters'))
    expect(statements.length).toBeGreaterThan(0)
    for (const s of statements) {
      expect(JSON.stringify(s.Resource)).toMatch(/parameter\/portfolio\/postgres\/superuser-password/)
      expect(JSON.stringify(s.Resource)).not.toContain('*')
    }
  })

  it('is hardened', () => {
    const c = container()
    expect(c.ReadonlyRootFilesystem).toBe(true)
    expect(c.LinuxParameters.Capabilities.Drop).toContain('ALL')
    expect(c.DockerSecurityOptions).toContain('no-new-privileges')
    expect(c.Privileged).not.toBe(true)
    expect(c.User).toBe('999:999')
    expect(c.Image).toContain('@sha256:')
    expect(c.LinuxParameters.Tmpfs.map((x: any) => x.ContainerPath).sort()).toEqual(['/tmp', '/var/run/postgresql'])
    expect(c.StopTimeout).toBe(120)
    expect(c.MemoryReservation).toBe(256)
    expect(c.Memory).toBe(512)
  })

  it('gives a first initdb 180 seconds before health checks count', () => {
    expect(container().HealthCheck.StartPeriod).toBe(180)
  })

  it('logs no statements', () => {
    expect(container().Command).toContain('log_statement=none')
  })

  it('keeps its logs for 14 days', () => {
    t.hasResourceProperties('AWS::Logs::LogGroup', { LogGroupName: '/portfolio/postgres', RetentionInDays: 14 })
    expect(container().LogConfiguration.Options['awslogs-stream-prefix']).toBe('postgres')
  })
})
