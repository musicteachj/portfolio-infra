import * as cdk from 'aws-cdk-lib'
import { Match, Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import { BaselineStack } from '../lib/baseline-stack'
import { CONFIG } from '../lib/config'

const env = { account: '111111111111', region: 'us-east-1' }

function build(alertEmail: string | undefined): Template {
  const app = new cdk.App()
  const stack = new BaselineStack(app, 'TestBaseline', { env, alertEmail })
  return Template.fromStack(stack)
}

describe('BaselineStack', () => {
  it('emails alerts from one topic', () => {
    const t = build('test@example.com')
    t.resourceCountIs('AWS::SNS::Topic', 1)
    t.hasResourceProperties('AWS::SNS::Topic', { TopicName: 'portfolio-alerts' })
    t.resourceCountIs('AWS::SNS::Subscription', 1)
    t.hasResourceProperties('AWS::SNS::Subscription', {
      Protocol: 'email',
      Endpoint: 'test@example.com',
    })
    t.hasResourceProperties('AWS::SSM::Parameter', {
      Name: '/portfolio/infra/alerts-topic-arn',
    })
  })

  it('lets EventBridge and CloudWatch publish alerts from this account only', () => {
    const t = build('test@example.com')
    t.hasResourceProperties('AWS::SNS::TopicPolicy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Effect: 'Allow',
            Action: 'sns:Publish',
            Principal: { Service: 'events.amazonaws.com' },
            Condition: { StringEquals: { 'aws:SourceAccount': '111111111111' } },
          }),
          Match.objectLike({
            Effect: 'Allow',
            Action: 'sns:Publish',
            Principal: { Service: 'cloudwatch.amazonaws.com' },
            Condition: { StringEquals: { 'aws:SourceAccount': '111111111111' } },
          }),
        ]),
      },
    })
  })

  it('refuses to synth without an alert address', () => {
    expect(() => build(undefined)).toThrow(/ALERT_EMAIL is required/)
  })

  it('records every management event to a private bucket kept 90 days', () => {
    const t = build('test@example.com')
    t.resourceCountIs('AWS::CloudTrail::Trail', 1)
    t.hasResourceProperties('AWS::CloudTrail::Trail', {
      IsMultiRegionTrail: true,
      IncludeGlobalServiceEvents: true,
      EnableLogFileValidation: true,
      IsLogging: true,
    })
    t.hasResourceProperties('AWS::S3::Bucket', {
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
      BucketEncryption: Match.objectLike({
        ServerSideEncryptionConfiguration: Match.anyValue(),
      }),
      LifecycleConfiguration: {
        Rules: Match.arrayWith([Match.objectLike({ ExpirationInDays: 90, Status: 'Enabled' })]),
      },
    })
  })

  it('runs an account Access Analyzer', () => {
    build('test@example.com').hasResourceProperties('AWS::AccessAnalyzer::Analyzer', { Type: 'ACCOUNT' })
  })

  it('watches for cost anomalies and the monthly forecast', () => {
    const t = build('test@example.com')
    t.resourceCountIs('AWS::CE::AnomalyMonitor', 0)
    t.hasResourceProperties('AWS::CE::AnomalySubscription', {
      Frequency: 'DAILY',
      Subscribers: [{ Type: 'EMAIL', Address: 'test@example.com' }],
    })
    const subs = t.findResources('AWS::CE::AnomalySubscription')
    expect(Object.values(subs)[0].Properties.MonitorArnList).toEqual([CONFIG.anomalyMonitorArn])
    const expr = JSON.parse(Object.values(subs)[0].Properties.ThresholdExpression)
    expect(expr).toEqual({
      Dimensions: {
        Key: 'ANOMALY_TOTAL_IMPACT_ABSOLUTE',
        MatchOptions: ['GREATER_THAN_OR_EQUAL'],
        Values: ['5'],
      },
    })
    t.hasResourceProperties('AWS::Budgets::Budget', {
      Budget: Match.objectLike({
        BudgetLimit: { Amount: 95, Unit: 'USD' },
        TimeUnit: 'MONTHLY',
        BudgetType: 'COST',
      }),
      NotificationsWithSubscribers: Match.arrayWith([
        Match.objectLike({
          Notification: Match.objectLike({
            NotificationType: 'FORECASTED',
            Threshold: 100,
            ThresholdType: 'PERCENTAGE',
            ComparisonOperator: 'GREATER_THAN',
          }),
        }),
        Match.objectLike({
          Notification: Match.objectLike({
            NotificationType: 'ACTUAL',
            Threshold: 100,
            ThresholdType: 'PERCENTAGE',
            ComparisonOperator: 'GREATER_THAN',
          }),
        }),
      ]),
    })
  })

  it('trusts GitHub for the portfolio site, and only its production environment on main', () => {
    const t = build('test@example.com')
    t.resourceCountIs('AWS::IAM::OIDCProvider', 1)
    t.hasResourceProperties('AWS::IAM::OIDCProvider', {
      Url: 'https://token.actions.githubusercontent.com',
      ClientIdList: ['sts.amazonaws.com'],
    })
    t.hasResourceProperties('AWS::IAM::Role', {
      RoleName: 'portfolio-site-deploy',
      AssumeRolePolicyDocument: {
        Statement: [
          Match.objectLike({
            Action: 'sts:AssumeRoleWithWebIdentity',
            Condition: {
              StringEquals: {
                'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
                'token.actions.githubusercontent.com:sub':
                  'repo:musicteachj/portfolio:environment:production',
              },
            },
          }),
        ],
      },
    })
  })

  it('lets the portfolio role touch only its bucket and its distribution', () => {
    const t = build('test@example.com')
    const bucketArn = `arn:aws:s3:::${CONFIG.portfolioBucket}`
    const distArn = `arn:aws:cloudfront::111111111111:distribution/${CONFIG.portfolioDistributionId}`
    const policies = t.findResources('AWS::IAM::Policy')
    const statements = Object.values(policies)
      .filter((p) => JSON.stringify(p.Properties.Roles).includes('PortfolioSiteDeploy'))
      .flatMap((p) => p.Properties.PolicyDocument.Statement)
    expect(statements).toEqual(
      expect.arrayContaining([
        { Effect: 'Allow', Action: 's3:ListBucket', Resource: bucketArn },
        {
          Effect: 'Allow',
          Action: ['s3:GetObject', 's3:PutObject', 's3:DeleteObject'],
          Resource: `${bucketArn}/*`,
        },
        {
          Effect: 'Allow',
          Action: ['cloudfront:CreateInvalidation', 'cloudfront:GetInvalidation'],
          Resource: distArn,
        },
      ]),
    )
    expect(statements).toHaveLength(3)
    for (const s of statements) expect(JSON.stringify(s.Resource)).not.toBe('"*"')
  })
})
