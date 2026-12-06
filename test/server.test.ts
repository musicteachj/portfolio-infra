import * as cdk from 'aws-cdk-lib'
import { Match, Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import { AppsStack } from '../lib/apps-stack'
import { CONFIG } from '../lib/config'
import { PARAM } from '../lib/shared-params'

const env = { account: '111111111111', region: 'us-east-1' }

function build(): Template {
  const app = new cdk.App()
  return Template.fromStack(new AppsStack(app, 'TestApps', { env }))
}

function alarmWith(t: Template, metricName: string, extra: Record<string, unknown> = {}) {
  t.hasResourceProperties('AWS::CloudWatch::Alarm', {
    MetricName: metricName,
    AlarmActions: Match.anyValue(),
    ...extra,
  })
}

describe('Server', () => {
  it('pins the server so a deploy never replaces it', () => {
    const t = build()
    t.resourceCountIs('AWS::EC2::Instance', 1)
    const [subnetId] = Object.keys(
      t.findResources('AWS::EC2::Subnet', { Properties: { AvailabilityZone: CONFIG.primaryAz } }),
    )
    t.hasResourceProperties('AWS::EC2::Instance', {
      ImageId: CONFIG.amiId,
      InstanceType: 't3a.medium',
      CreditSpecification: { CPUCredits: 'standard' },
      SubnetId: { Ref: subnetId },
      BlockDeviceMappings: [
        Match.objectLike({
          DeviceName: '/dev/xvda',
          Ebs: Match.objectLike({ VolumeSize: 30, VolumeType: 'gp3', Encrypted: true }),
        }),
      ],
    })
    const params = Object.values((t.toJSON().Parameters ?? {}) as Record<string, { Type: string }>)
    expect(params.some((p) => p.Type === 'AWS::SSM::Parameter::Value<AWS::EC2::Image::Id>')).toBe(false)
    const [instance] = Object.values(t.findResources('AWS::EC2::Instance'))
    expect(instance.Properties.KeyName).toBeUndefined()
    expect(JSON.stringify(instance.Properties.UserData)).not.toContain('Fn::Sub')
  })

  it('requires IMDSv2 with a hop limit of 1, in place and with no launch template', () => {
    const t = build()
    t.resourceCountIs('AWS::EC2::LaunchTemplate', 0)
    t.hasResourceProperties('AWS::EC2::Instance', {
      MetadataOptions: { HttpTokens: 'required', HttpPutResponseHopLimit: 1, HttpEndpoint: 'enabled' },
    })
    const [instance] = Object.values(t.findResources('AWS::EC2::Instance'))
    expect(instance.Properties.LaunchTemplate).toBeUndefined()
  })

  it('waits for the internet gateway attachment', () => {
    const t = build()
    const [attachment] = Object.keys(t.findResources('AWS::EC2::VPCGatewayAttachment'))
    for (const type of ['AWS::EC2::Instance', 'AWS::EC2::EIP']) {
      const [res] = Object.values(t.findResources(type))
      expect(res.DependsOn).toContain(attachment)
    }
  })

  it('keeps the instance logical ID stable', () => {
    // A changed ID means CloudFormation would replace the server (and its public address).
    const t = build()
    expect(Object.keys(t.findResources('AWS::EC2::Instance'))).toEqual(['ServerInstanceE518391B'])
  })

  it('allows no SSH and no CIDR ingress', () => {
    const t = build()
    // The load balancer (Edge) owns a second, public-facing group; this test is about the server's.
    const sgs = t.findResources('AWS::EC2::SecurityGroup', {
      Properties: { GroupDescription: 'Portfolio server: no SSH, no public ingress' },
    })
    expect(Object.keys(sgs).length).toBe(1)
    const [sg] = Object.values(sgs)
    const inline = (sg.Properties.SecurityGroupIngress ?? []) as Array<Record<string, unknown>>
    for (const rule of inline) {
      expect(rule.CidrIp).toBeUndefined()
      expect(rule.CidrIpv6).toBeUndefined()
      expect(rule.FromPort).not.toBe(22)
    }
    const separate = Object.values(t.findResources('AWS::EC2::SecurityGroupIngress'))
    for (const r of separate) {
      expect(r.Properties.CidrIp).toBeUndefined()
      expect(r.Properties.CidrIpv6).toBeUndefined()
      expect(r.Properties.FromPort).not.toBe(22)
    }
    expect(sg.Properties.SecurityGroupEgress).toEqual([
      expect.objectContaining({ CidrIp: '0.0.0.0/0', IpProtocol: '-1' }),
    ])
  })

  it('attaches the retained volume and an Elastic IP', () => {
    const t = build()
    t.resourceCountIs('AWS::EC2::VolumeAttachment', 1)
    t.hasResourceProperties('AWS::EC2::VolumeAttachment', {
      Device: '/dev/sdf',
      VolumeId: Match.anyValue(),
      InstanceId: Match.anyValue(),
    })
    const [att] = Object.values(t.findResources('AWS::EC2::VolumeAttachment'))
    const ref = (att.Properties.VolumeId as { Ref: string }).Ref
    const param = t.toJSON().Parameters[ref]
    expect(param.Default).toBe(PARAM.dataVolumeId)
    t.resourceCountIs('AWS::EC2::EIP', 1)
    t.hasResourceProperties('AWS::EC2::EIP', { Domain: 'vpc' })
    t.resourceCountIs('AWS::EC2::EIPAssociation', 1)
    t.hasResourceProperties('AWS::EC2::EIPAssociation', {
      AllocationId: Match.anyValue(),
      InstanceId: Match.anyValue(),
    })
  })

  it('lets the server run ECS and Session Manager, and nothing more', () => {
    const t = build()
    const roles = Object.values(t.findResources('AWS::IAM::Role')).filter((r) =>
      JSON.stringify(r.Properties.AssumeRolePolicyDocument).includes('ec2.amazonaws.com'),
    )
    expect(roles.length).toBe(1)
    const arns = (roles[0].Properties.ManagedPolicyArns as Array<{ 'Fn::Join': [string, unknown[]] }>).map((m) =>
      String(m['Fn::Join'][1].at(-1)),
    )
    expect(arns.sort()).toEqual(
      [
        ':iam::aws:policy/service-role/AmazonEC2ContainerServiceforEC2Role',
        ':iam::aws:policy/AmazonSSMManagedInstanceCore',
        ':iam::aws:policy/CloudWatchAgentServerPolicy',
      ].sort(),
    )
    // The server's own role has exactly one inline statement: a Deny on reading app parameters.
    const serverRoleId = Object.entries(t.findResources('AWS::IAM::Role')).find(([, r]) =>
      JSON.stringify(r.Properties.AssumeRolePolicyDocument).includes('ec2.amazonaws.com'),
    )?.[0]
    expect(serverRoleId).toBeDefined()
    const own = Object.values(t.findResources('AWS::IAM::Policy')).filter((p) =>
      JSON.stringify(p.Properties.Roles).includes(String(serverRoleId)),
    )
    expect(own).toHaveLength(1)
    expect(own[0].Properties.PolicyDocument.Statement).toEqual([
      {
        Effect: 'Deny',
        Action: ['ssm:GetParameter', 'ssm:GetParameters', 'ssm:GetParametersByPath', 'ssm:GetParameterHistory'],
        Resource: { 'Fn::Join': ['', ['arn:', { Ref: 'AWS::Partition' }, ':ssm:us-east-1:111111111111:parameter/portfolio/*']] },
      },
    ])
  })

  it('alarms on the server', () => {
    const t = build()
    // Six server alarms, the four silent no-healthy-host and four silent target-5xx alarms and
    // Open Door's silent sandbox-day-limit alarm (see app-slot.test.ts), and the two job and load
    // balancer alarms (see apps-stack.test.ts).
    t.resourceCountIs('AWS::CloudWatch::Alarm', 17)
    alarmWith(t, 'StatusCheckFailed_System', {
      Namespace: 'AWS/EC2',
      Statistic: 'Maximum',
      Period: 60,
      EvaluationPeriods: 2,
      DatapointsToAlarm: 2,
      Threshold: 1,
      ComparisonOperator: 'GreaterThanOrEqualToThreshold',
    })
    alarmWith(t, 'StatusCheckFailed_Instance', {
      Namespace: 'AWS/EC2',
      Statistic: 'Maximum',
      Period: 60,
      EvaluationPeriods: 2,
      DatapointsToAlarm: 2,
      Threshold: 1,
      ComparisonOperator: 'GreaterThanOrEqualToThreshold',
    })
    alarmWith(t, 'CPUCreditBalance', {
      Namespace: 'AWS/EC2',
      Statistic: 'Minimum',
      Period: 300,
      Threshold: 100,
      ComparisonOperator: 'LessThanThreshold',
    })
    alarmWith(t, 'mem_used_percent', {
      Namespace: 'CWAgent',
      Period: 300,
      EvaluationPeriods: 2,
      DatapointsToAlarm: 2,
      Threshold: 85,
      ComparisonOperator: 'GreaterThanThreshold',
      Dimensions: [Match.objectLike({ Name: 'InstanceId' })],
    })
    alarmWith(t, 'disk_used_percent', {
      Namespace: 'CWAgent',
      Period: 300,
      Threshold: 80,
      ComparisonOperator: 'GreaterThanThreshold',
      TreatMissingData: 'breaching',
      Dimensions: Match.arrayWith([
        Match.objectLike({ Name: 'InstanceId' }),
        { Name: 'fstype', Value: 'xfs' },
        { Name: 'path', Value: '/data' },
      ]),
    })
    alarmWith(t, 'disk_used_percent', {
      AlarmName: 'portfolio-server-root-disk-high',
      Namespace: 'CWAgent',
      Period: 300,
      EvaluationPeriods: 2,
      DatapointsToAlarm: 2,
      Threshold: 80,
      ComparisonOperator: 'GreaterThanThreshold',
      TreatMissingData: 'notBreaching',
      Dimensions: Match.arrayEquals([
        { Name: 'InstanceId', Value: Match.anyValue() },
        { Name: 'fstype', Value: 'xfs' },
        { Name: 'path', Value: '/' },
      ]),
    })
    const params = t.toJSON().Parameters as Record<string, { Default?: string }>
    const alertsParam = Object.keys(params).find((k) => params[k].Default === PARAM.alertsTopicArn) as string
    const all = Object.values(t.findResources('AWS::CloudWatch::Alarm')).filter(
      (a) => /^portfolio-server-/.test(String(a.Properties.AlarmName)),
    )
    expect(all).toHaveLength(6)
    const actionsOf = (name: string) =>
      JSON.stringify(all.find((a) => a.Properties.MetricName === name)?.Properties.AlarmActions)
    expect(actionsOf('StatusCheckFailed_System')).toMatch(/arn:.*automate:.*ec2:recover/)
    expect(actionsOf('StatusCheckFailed_Instance')).toMatch(/arn:.*automate:.*ec2:reboot/)
    for (const a of all) {
      expect(a.Properties.AlarmName).toMatch(/^portfolio-server-/)
      expect(JSON.stringify(a.Properties.AlarmActions)).toContain(alertsParam)
      expect(JSON.stringify(a.Properties.OKActions)).toContain(alertsParam)
    }
    const disk = all.find((a) => a.Properties.AlarmName === 'portfolio-server-data-disk-high')
    expect(disk?.Properties.Dimensions).toHaveLength(3)
  })
})
