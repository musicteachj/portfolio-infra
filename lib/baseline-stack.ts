import * as cdk from 'aws-cdk-lib'
import * as accessanalyzer from 'aws-cdk-lib/aws-accessanalyzer'
import * as budgets from 'aws-cdk-lib/aws-budgets'
import * as cloudtrail from 'aws-cdk-lib/aws-cloudtrail'
import * as ce from 'aws-cdk-lib/aws-ce'
import * as iam from 'aws-cdk-lib/aws-iam'
import * as s3 from 'aws-cdk-lib/aws-s3'
import * as sns from 'aws-cdk-lib/aws-sns'
import * as subs from 'aws-cdk-lib/aws-sns-subscriptions'
import * as ssm from 'aws-cdk-lib/aws-ssm'
import type { Construct } from 'constructs'
import { CONFIG } from './config'
import { PARAM } from './shared-params'

export interface BaselineStackProps extends cdk.StackProps {
  alertEmail: string | undefined
}

const GITHUB_ISSUER = 'token.actions.githubusercontent.com'

export class BaselineStack extends cdk.Stack {
  public readonly githubOidcProvider: iam.OidcProviderNative

  constructor(scope: Construct, id: string, props: BaselineStackProps) {
    super(scope, id, props)

    const { alertEmail } = props
    if (!alertEmail) {
      throw new Error('ALERT_EMAIL is required (the address that receives portfolio alerts)')
    }

    // Alerts: one topic, one email subscriber. The Apps stack imports the ARN
    // from SSM, so the publish permissions must be granted here.
    const alerts = new sns.Topic(this, 'AlertsTopic', { topicName: 'portfolio-alerts' })
    alerts.addSubscription(new subs.EmailSubscription(alertEmail))
    for (const service of ['events.amazonaws.com', 'cloudwatch.amazonaws.com']) {
      alerts.addToResourcePolicy(
        new iam.PolicyStatement({
          effect: iam.Effect.ALLOW,
          principals: [new iam.ServicePrincipal(service)],
          actions: ['sns:Publish'],
          resources: [alerts.topicArn],
          conditions: { StringEquals: { 'aws:SourceAccount': this.account } },
        }),
      )
    }
    new ssm.StringParameter(this, 'AlertsTopicArnParam', {
      parameterName: PARAM.alertsTopicArn,
      stringValue: alerts.topicArn,
    })

    // CloudTrail: all management events, all regions, kept 90 days.
    const trailBucket = new s3.Bucket(this, 'TrailBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      lifecycleRules: [{ expiration: cdk.Duration.days(90) }],
    })
    new cloudtrail.Trail(this, 'Trail', {
      bucket: trailBucket,
      isMultiRegionTrail: true,
      includeGlobalServiceEvents: true,
      enableFileValidation: true,
      managementEvents: cloudtrail.ReadWriteType.ALL,
    })

    new accessanalyzer.CfnAnalyzer(this, 'AccessAnalyzer', { type: 'ACCOUNT' })

    // Cost: anomaly alerts on the account's existing AWS services monitor (an account may have
    // only one, so we subscribe to it rather than create another), plus a monthly budget with a
    // forecast alert.
    new ce.CfnAnomalySubscription(this, 'CostAnomalySubscription', {
      subscriptionName: 'portfolio-anomalies-5-usd',
      frequency: 'DAILY',
      monitorArnList: [CONFIG.anomalyMonitorArn],
      subscribers: [{ type: 'EMAIL', address: alertEmail }],
      thresholdExpression: JSON.stringify({
        Dimensions: {
          Key: 'ANOMALY_TOTAL_IMPACT_ABSOLUTE',
          MatchOptions: ['GREATER_THAN_OR_EQUAL'],
          Values: ['5'],
        },
      }),
    })
    const budgetNotification = (type: 'FORECASTED' | 'ACTUAL') => ({
      notification: {
        notificationType: type,
        comparisonOperator: 'GREATER_THAN',
        threshold: 100,
        thresholdType: 'PERCENTAGE',
      },
      subscribers: [{ subscriptionType: 'EMAIL', address: alertEmail }],
    })
    new budgets.CfnBudget(this, 'MonthlyBudget', {
      budget: {
        budgetName: 'portfolio-monthly',
        budgetType: 'COST',
        timeUnit: 'MONTHLY',
        budgetLimit: { amount: CONFIG.monthlyBudgetUsd, unit: 'USD' },
      },
      notificationsWithSubscribers: [budgetNotification('FORECASTED'), budgetNotification('ACTUAL')],
    })

    // GitHub OIDC. The Apps stack imports this provider by ARN.
    this.githubOidcProvider = new iam.OidcProviderNative(this, 'GithubOidc', {
      url: `https://${GITHUB_ISSUER}`,
      clientIds: ['sts.amazonaws.com'],
    })

    // The portfolio site deploys from its production environment only.
    const role = new iam.Role(this, 'PortfolioSiteDeploy', {
      roleName: 'portfolio-site-deploy',
      assumedBy: new iam.WebIdentityPrincipal(this.githubOidcProvider.oidcProviderArn, {
        StringEquals: {
          [`${GITHUB_ISSUER}:aud`]: 'sts.amazonaws.com',
          [`${GITHUB_ISSUER}:sub`]: `repo:${CONFIG.githubOwner}/portfolio:environment:production`,
        },
      }),
    })
    const bucketArn = `arn:aws:s3:::${CONFIG.portfolioBucket}`
    role.addToPolicy(
      new iam.PolicyStatement({ actions: ['s3:ListBucket'], resources: [bucketArn] }),
    )
    role.addToPolicy(
      new iam.PolicyStatement({
        actions: ['s3:GetObject', 's3:PutObject', 's3:DeleteObject'],
        resources: [`${bucketArn}/*`],
      }),
    )
    role.addToPolicy(
      new iam.PolicyStatement({
        actions: ['cloudfront:CreateInvalidation', 'cloudfront:GetInvalidation'],
        resources: [
          `arn:aws:cloudfront::${this.account}:distribution/${CONFIG.portfolioDistributionId}`,
        ],
      }),
    )
  }
}
