import * as cdk from 'aws-cdk-lib'
import { Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import { AppsStack } from '../lib/apps-stack'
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
    // The four no-healthy-host alarms stay silent until their app is live (see app-slot.test.ts).
    const alarms = Object.values(t.findResources('AWS::CloudWatch::Alarm')).filter(
      (a: any) => !String(a.Properties.AlarmName).endsWith('-no-healthy-host'),
    )
    expect(alarms.length).toBe(5)
    const params = t.toJSON().Parameters as Record<string, { Default?: string }>
    const alertsParam = Object.keys(params).find((k) => params[k].Default === PARAM.alertsTopicArn) as string
    for (const a of alarms) {
      expect(JSON.stringify(a.Properties.AlarmActions)).toContain(alertsParam)
    }
    expect(alertsParam).toBeDefined()
  })

  it('publishes the VPC CIDR and cluster name for other stacks', () => {
    const { t } = build()
    t.hasResourceProperties('AWS::SSM::Parameter', { Name: PARAM.vpcCidr, Type: 'String', Value: CONFIG.vpcCidr })
    t.hasResourceProperties('AWS::SSM::Parameter', { Name: PARAM.clusterName, Type: 'String', Value: 'portfolio' })
  })

  it('exposes vpc, cluster, server, and alerts', () => {
    const { stack } = build()
    expect(stack.vpc).toBeDefined()
    expect(stack.cluster).toBeDefined()
    expect(stack.server.instance).toBeDefined()
    expect(stack.alerts).toBeDefined()
  })
})
