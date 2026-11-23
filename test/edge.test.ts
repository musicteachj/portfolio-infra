import * as cdk from 'aws-cdk-lib'
import { Match, Template } from 'aws-cdk-lib/assertions'
import { beforeAll, describe, expect, it } from 'vitest'
import { AppsStack } from '../lib/apps-stack'
import { PARAM } from '../lib/shared-params'

const env = { account: '111111111111', region: 'us-east-1' }

let t: Template

beforeAll(() => {
  const app = new cdk.App()
  t = Template.fromStack(new AppsStack(app, 'TestApps', { env }))
})

function alb(): { id: string; props: Record<string, any> } {
  const found = Object.entries(t.findResources('AWS::ElasticLoadBalancingV2::LoadBalancer'))
  expect(found).toHaveLength(1)
  return { id: found[0][0], props: (found[0][1] as any).Properties }
}

describe('Edge', () => {
  it('uses exactly two subnets', () => {
    expect(alb().props.Subnets).toHaveLength(2)
    expect(alb().props.Scheme).toBe('internet-facing')
    expect(alb().props.IpAddressType).toBe('ipv4')
  })

  it('redirects HTTP and answers unknown hosts with 404', () => {
    t.hasResourceProperties('AWS::ElasticLoadBalancingV2::Listener', {
      Port: 80,
      Protocol: 'HTTP',
      DefaultActions: [
        { Type: 'redirect', RedirectConfig: { Protocol: 'HTTPS', Port: '443', StatusCode: 'HTTP_301' } },
      ],
    })
    t.hasResourceProperties('AWS::ElasticLoadBalancingV2::Listener', {
      Port: 443,
      Protocol: 'HTTPS',
      DefaultActions: [
        {
          Type: 'fixed-response',
          FixedResponseConfig: { StatusCode: '404', ContentType: 'text/plain', MessageBody: 'Not found' },
        },
      ],
    })
  })

  it('speaks TLS 1.2 and up with the wildcard certificate', () => {
    t.hasResourceProperties('AWS::ElasticLoadBalancingV2::Listener', {
      Port: 443,
      SslPolicy: 'ELBSecurityPolicy-TLS13-1-2-2021-06',
      Certificates: [{ CertificateArn: Match.anyValue() }],
    })
    const params = t.toJSON().Parameters as Record<string, any>
    const certParam = Object.entries(params).find(([, v]) => v.Default === PARAM.certificateArn)
    expect(certParam).toBeDefined()
    const listener = Object.values(t.findResources('AWS::ElasticLoadBalancingV2::Listener')).find(
      (r: any) => r.Properties.Port === 443,
    ) as any
    expect(listener.Properties.Certificates[0].CertificateArn).toEqual({ Ref: certParam![0] })
  })

  it('holds idle connections 120 seconds, drops bad headers, and logs 14 days', () => {
    const attrs = alb().props.LoadBalancerAttributes as Array<{ Key: string; Value: string }>
    const get = (k: string) => attrs.find((a) => a.Key === k)?.Value
    expect(get('idle_timeout.timeout_seconds')).toBe('120')
    expect(get('routing.http.drop_invalid_header_fields.enabled')).toBe('true')
    expect(get('access_logs.s3.enabled')).toBe('true')
    expect(get('access_logs.s3.prefix')).toBe('alb')
    t.hasResourceProperties('AWS::S3::Bucket', {
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
      BucketEncryption: {
        ServerSideEncryptionConfiguration: [{ ServerSideEncryptionByDefault: { SSEAlgorithm: 'AES256' } }],
      },
      LifecycleConfiguration: { Rules: [Match.objectLike({ ExpirationInDays: 14, Status: 'Enabled' })] },
    })
  })

  it('is the only way into the server', () => {
    const albGroupIds = Object.keys(
      t.findResources('AWS::EC2::SecurityGroup', {
        Properties: { GroupDescription: Match.stringLikeRegexp('LB') },
      }),
    )
    expect(albGroupIds).toHaveLength(1)
    const ingress = Object.values(
      t.findResources('AWS::EC2::SecurityGroupIngress', {
        Properties: { FromPort: 32768, ToPort: 65535, IpProtocol: 'tcp' },
      }),
    )
    expect(ingress).toHaveLength(1)
    const p = (ingress[0] as any).Properties
    expect(p.SourceSecurityGroupId).toEqual({ 'Fn::GetAtt': [albGroupIds[0], 'GroupId'] })
    expect(p.CidrIp).toBeUndefined()
  })

  it('publishes its DNS name and zone id', () => {
    t.hasResourceProperties('AWS::SSM::Parameter', { Name: PARAM.albDnsName, Type: 'String' })
    t.hasResourceProperties('AWS::SSM::Parameter', { Name: PARAM.albZoneId, Type: 'String' })
  })
})
