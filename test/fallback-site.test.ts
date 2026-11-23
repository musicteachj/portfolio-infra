import * as cdk from 'aws-cdk-lib'
import * as acm from 'aws-cdk-lib/aws-certificatemanager'
import { Match, Template } from 'aws-cdk-lib/assertions'
import { beforeAll, describe, expect, it } from 'vitest'
import { APPS } from '../lib/apps'
import { FallbackSite } from '../lib/constructs/fallback-site'
import { PARAM } from '../lib/shared-params'

const env = { account: '111111111111', region: 'us-east-1' }
let t: Template

beforeAll(() => {
  const app = new cdk.App()
  const stack = new cdk.Stack(app, 'TestFallback', { env })
  const certificate = acm.Certificate.fromCertificateArn(
    stack,
    'Cert',
    'arn:aws:acm:us-east-1:111111111111:certificate/abc',
  )
  new FallbackSite(stack, 'Fallback', { certificate })
  t = Template.fromStack(stack)
})

describe('FallbackSite', () => {
  it('serves the four hosts from a private bucket', () => {
    t.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        Aliases: APPS.map((a) => a.host),
        ViewerCertificate: Match.objectLike({
          AcmCertificateArn: 'arn:aws:acm:us-east-1:111111111111:certificate/abc',
        }),
        PriceClass: 'PriceClass_100',
        DefaultCacheBehavior: Match.objectLike({ ViewerProtocolPolicy: 'redirect-to-https' }),
      }),
    })
    t.resourceCountIs('AWS::CloudFront::OriginAccessControl', 1)
    t.hasResourceProperties('AWS::S3::Bucket', {
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
      BucketEncryption: Match.anyValue(),
      WebsiteConfiguration: Match.absent(),
    })
    t.hasResource('AWS::S3::Bucket', { DeletionPolicy: 'Retain', UpdateReplacePolicy: 'Retain' })
    t.hasResource('AWS::CloudFront::Distribution', { DeletionPolicy: 'Retain', UpdateReplacePolicy: 'Retain' })
  })

  it('runs the host function on every viewer request', () => {
    t.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        DefaultCacheBehavior: Match.objectLike({
          FunctionAssociations: [Match.objectLike({ EventType: 'viewer-request' })],
        }),
      }),
    })
    t.hasResourceProperties('AWS::CloudFront::Function', {
      FunctionConfig: Match.objectLike({ Runtime: 'cloudfront-js-2.0' }),
    })
  })

  it('adds the managed security headers', () => {
    t.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        DefaultCacheBehavior: Match.objectLike({
          ResponseHeadersPolicyId: '67f7725c-6f97-4210-82d7-5512b31e9d03',
        }),
      }),
    })
  })

  it('deploys the pages and invalidates the cache', () => {
    t.hasResourceProperties('Custom::CDKBucketDeployment', { DistributionPaths: ['/*'] })
  })

  it('keeps the deployment Lambda logs for 14 days and has no default root object', () => {
    const groups = Object.values(t.findResources('AWS::Logs::LogGroup')) as any[]
    expect(groups.length).toBeGreaterThan(0)
    for (const g of groups) expect(g.Properties.RetentionInDays).toBe(14)
    const [bd] = Object.values(t.findResources('Custom::CDKBucketDeployment')) as any[]
    expect(bd.Properties.DestinationBucketName).toBeDefined()
    const [fn] = Object.values(t.findResources('AWS::Lambda::Function', { Properties: { Handler: 'index.handler' } })) as any[]
    expect(JSON.stringify(fn.Properties.LoggingConfig)).toContain('LogGroup')
    const [dist] = Object.values(t.findResources('AWS::CloudFront::Distribution')) as any[]
    expect(dist.Properties.DistributionConfig.DefaultRootObject).toBeUndefined()
  })

  it('publishes its domain', () => {
    t.hasResourceProperties('AWS::SSM::Parameter', { Name: PARAM.fallbackDomain, Type: 'String' })
  })
})
