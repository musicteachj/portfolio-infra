import * as cdk from 'aws-cdk-lib'
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch'
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions'
import * as ec2 from 'aws-cdk-lib/aws-ec2'
import * as ecr from 'aws-cdk-lib/aws-ecr'
import * as ecs from 'aws-cdk-lib/aws-ecs'
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2'
import * as iam from 'aws-cdk-lib/aws-iam'
import * as logs from 'aws-cdk-lib/aws-logs'
import * as sns from 'aws-cdk-lib/aws-sns'
import { Construct } from 'constructs'
import type { AppSpec } from '../apps'
import { CONFIG } from '../config'

const GITHUB_OIDC_HOST = 'token.actions.githubusercontent.com'

export interface AppSlotProps {
  app: AppSpec
  cluster: ecs.ICluster
  vpc: ec2.IVpc
  listener: elbv2.IApplicationListener
  alerts: sns.ITopic
  oidcProviderArn: string
}

// Everything one app needs before its first deploy: an image repository, logs, roles, a route
// from its host, a no-healthy-host alarm, an alarm on its own 5xx answers, and any log-line alarms. The deploy workflow registers task definitions and
// the service outside CDK, so nothing here is granted automatically: every permission is written out.
export class AppSlot extends Construct {
  public readonly repository: ecr.Repository
  public readonly logGroup: logs.LogGroup
  public readonly executionRole: iam.Role
  public readonly taskRole: iam.Role
  public readonly deployRole: iam.Role
  public readonly targetGroup: elbv2.ApplicationTargetGroup
  public readonly noHealthyHostAlarm: cloudwatch.Alarm
  public readonly target5xxAlarm: cloudwatch.Alarm
  public readonly logAlarms: cloudwatch.Alarm[]

  constructor(scope: Construct, id: string, props: AppSlotProps) {
    super(scope, id)
    const { app } = props
    const slug = app.slug
    const stack = cdk.Stack.of(this)

    // The name is fixed and the stack is rebuildable, so RETAIN would make a rebuild fail with
    // "already exists". Each app's CI rebuilds the images. emptyOnDelete sets the native EmptyOnDelete
    // property, so CloudFormation empties the repository before it deletes it.
    this.repository = new ecr.Repository(this, 'Repository', {
      repositoryName: `portfolio/${slug}`,
      imageScanOnPush: true,
      lifecycleRules: [{ maxImageCount: 5 }],
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      emptyOnDelete: true,
    })

    this.logGroup = new logs.LogGroup(this, 'LogGroup', {
      logGroupName: `/portfolio/${slug}`,
      retention: logs.RetentionDays.TWO_WEEKS,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    })

    // Only tasks from this account can assume the two task roles (confused-deputy guard).
    const ecsTasks = new iam.ServicePrincipal('ecs-tasks.amazonaws.com', {
      conditions: { StringEquals: { 'aws:SourceAccount': stack.account } },
    })

    // Pulls the image, reads this app's secrets, and writes its logs. Nothing else.
    this.executionRole = new iam.Role(this, 'ExecutionRole', {
      roleName: `${slug}-execution`,
      assumedBy: ecsTasks,
      inlinePolicies: {
        execution: new iam.PolicyDocument({
          statements: [
            new iam.PolicyStatement({
              actions: ['ssm:GetParameters'],
              resources: [`arn:aws:ssm:${stack.region}:${stack.account}:parameter/portfolio/${slug}/*`],
            }),
            new iam.PolicyStatement({ actions: ['ecr:GetAuthorizationToken'], resources: ['*'] }),
            new iam.PolicyStatement({
              actions: ['ecr:BatchGetImage', 'ecr:GetDownloadUrlForLayer'],
              resources: [this.repository.repositoryArn],
            }),
            // The group's ARN ends in ":*", which covers its streams.
            new iam.PolicyStatement({
              actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
              resources: [this.logGroup.logGroupArn],
            }),
          ],
        }),
      },
    })

    // The app's own identity at runtime: no AWS permissions at all.
    this.taskRole = new iam.Role(this, 'TaskRole', { roleName: `${slug}-task`, assumedBy: ecsTasks })

    // GitHub's immutable subject: owner login@owner ID / repo name@repo ID.
    const repoName = app.repo.split('/')[1]
    this.deployRole = new iam.Role(this, 'DeployRole', {
      roleName: `${slug}-deploy`,
      assumedBy: new iam.WebIdentityPrincipal(props.oidcProviderArn, {
        StringEquals: {
          [`${GITHUB_OIDC_HOST}:aud`]: 'sts.amazonaws.com',
          [`${GITHUB_OIDC_HOST}:sub`]: `repo:${CONFIG.githubOwner}@${CONFIG.githubOwnerId}/${repoName}@${app.repoId}:environment:production`,
        },
      }),
      maxSessionDuration: cdk.Duration.hours(1),
      inlinePolicies: {
        deploy: new iam.PolicyDocument({
          statements: [
            new iam.PolicyStatement({ actions: ['ecr:GetAuthorizationToken'], resources: ['*'] }),
            new iam.PolicyStatement({
              actions: [
                'ecr:BatchCheckLayerAvailability',
                'ecr:InitiateLayerUpload',
                'ecr:UploadLayerPart',
                'ecr:CompleteLayerUpload',
                'ecr:PutImage',
                'ecr:BatchGetImage',
                'ecr:GetDownloadUrlForLayer',
                'ecr:DescribeImages',
              ],
              resources: [this.repository.repositoryArn],
            }),
            // These two have no resource-level permissions. PassRole (below) limits which roles a
            // task definition from this role can use, but it could still mount host paths on the
            // shared server. A compromised deploy of one app is therefore treated as able to reach
            // the host. Two layers refuse privileged containers: the ECS agent setting
            // ECS_DISABLE_PRIVILEGED=true and the IAM deny below. The remaining mitigations are the
            // protected `production` GitHub environment (James's approval) and pinned schedule
            // revisions. See the design's decisions log entry dated 2026-11-22.
            new iam.PolicyStatement({
              actions: ['ecs:RegisterTaskDefinition', 'ecs:DescribeTaskDefinition'],
              resources: ['*'],
            }),
            new iam.PolicyStatement({
              effect: iam.Effect.DENY,
              actions: ['ecs:RegisterTaskDefinition'],
              resources: ['*'],
              conditions: { StringEquals: { 'ecs:privileged': 'true' } },
            }),
            new iam.PolicyStatement({
              actions: ['iam:PassRole'],
              resources: [this.executionRole.roleArn, this.taskRole.roleArn],
              conditions: { StringEquals: { 'iam:PassedToService': 'ecs-tasks.amazonaws.com' } },
            }),
            // The condition keeps this role's service on this app's own task definition families.
            new iam.PolicyStatement({
              actions: ['ecs:CreateService', 'ecs:UpdateService'],
              resources: [`arn:aws:ecs:${stack.region}:${stack.account}:service/portfolio/${slug}`],
              conditions: {
                ArnLike: {
                  'ecs:task-definition': `arn:aws:ecs:${stack.region}:${stack.account}:task-definition/${slug}-*`,
                },
              },
            }),
            // Separate and unconditioned: DescribeServices does not support ecs:task-definition.
            new iam.PolicyStatement({
              actions: ['ecs:DescribeServices'],
              resources: [`arn:aws:ecs:${stack.region}:${stack.account}:service/portfolio/${slug}`],
            }),
            new iam.PolicyStatement({
              actions: ['ecs:RunTask'],
              resources: [`arn:aws:ecs:${stack.region}:${stack.account}:task-definition/${slug}-*`],
              conditions: { ArnEquals: { 'ecs:cluster': props.cluster.clusterArn } },
            }),
            new iam.PolicyStatement({
              actions: ['ecs:DescribeTasks'],
              resources: [`arn:aws:ecs:${stack.region}:${stack.account}:task/portfolio/*`],
            }),
            // The deploy script records each job's task definition revision here. The schedules
            // read it at the next infra deploy, so a new revision runs only after James approves.
            // Exact parameters, so an app with no jobs gets no statement at all.
            ...(app.jobs.length > 0
              ? [
                  new iam.PolicyStatement({
                    actions: ['ssm:PutParameter'],
                    resources: app.jobs.map(
                      (job) => `arn:aws:ssm:${stack.region}:${stack.account}:parameter/portfolio/${slug}/${job.name}-revision`,
                    ),
                  }),
                ]
              : []),
            new iam.PolicyStatement({
              actions: ['logs:GetLogEvents'],
              resources: [
                `arn:aws:logs:${stack.region}:${stack.account}:log-group:/portfolio/${slug}:log-stream:*`,
              ],
            }),
          ],
        }),
      },
    })

    // No targets here: the service Phase 3 creates registers its tasks. ECS replaces the port
    // with the host port it picks.
    this.targetGroup = new elbv2.ApplicationTargetGroup(this, 'TargetGroup', {
      targetGroupName: slug,
      vpc: props.vpc,
      targetType: elbv2.TargetType.INSTANCE,
      protocol: elbv2.ApplicationProtocol.HTTP,
      port: app.containerPort,
      healthCheck: {
        path: app.livenessPath,
        interval: cdk.Duration.seconds(15),
        timeout: cdk.Duration.seconds(5),
        healthyThresholdCount: 2,
        unhealthyThresholdCount: 3,
        healthyHttpCodes: '200',
      },
      deregistrationDelay: cdk.Duration.seconds(app.deregistrationDelaySeconds),
    })

    new elbv2.ApplicationListenerRule(this, 'Rule', {
      listener: props.listener,
      priority: app.listenerPriority,
      conditions: [elbv2.ListenerCondition.hostHeaders([app.host])],
      action: elbv2.ListenerAction.forward([this.targetGroup]),
    })

    // Missing data counts as a breach: a target group with no tasks reports nothing.
    this.noHealthyHostAlarm = new cloudwatch.Alarm(this, 'NoHealthyHost', {
      alarmName: `${slug}-no-healthy-host`,
      metric: this.targetGroup.metrics.healthyHostCount({
        statistic: 'Minimum',
        period: cdk.Duration.seconds(60),
      }),
      evaluationPeriods: 2,
      datapointsToAlarm: 2,
      threshold: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.BREACHING,
    })

    // The app's own 5xx answers, which `portfolio-alb-5xx` doesn't see (it counts only the load
    // balancer's). Ten or more in each of two 5-minute periods: a run of failures a visitor would
    // notice, not one bad request. No traffic is no data, which is fine.
    this.target5xxAlarm = new cloudwatch.Alarm(this, 'Target5xx', {
      alarmName: `${slug}-target-5xx`,
      alarmDescription: `${app.host} is answering with 5xx errors`,
      metric: this.targetGroup.metrics.httpCodeTarget(elbv2.HttpCodeTarget.TARGET_5XX_COUNT, {
        statistic: 'Sum',
        period: cdk.Duration.minutes(5),
      }),
      threshold: 10,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      evaluationPeriods: 2,
      datapointsToAlarm: 2,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    })

    // A fixed line the app logs, counted by a filter on the JSON `message` field. Any one in five
    // minutes alarms; no line is no data, which is fine.
    this.logAlarms = (app.logAlarms ?? []).map((spec) => {
      const metricName = spec.name
        .split('-')
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join('')
      const filter = new logs.MetricFilter(this, `LogFilter-${spec.name}`, {
        logGroup: this.logGroup,
        filterPattern: logs.FilterPattern.stringValue('$.message', '=', spec.message),
        metricNamespace: `Portfolio/${slug}`,
        metricName,
        metricValue: '1',
      })
      return new cloudwatch.Alarm(this, `LogAlarm-${spec.name}`, {
        alarmName: `${slug}-${spec.name}`,
        alarmDescription: spec.description,
        metric: filter.metric({ statistic: 'Sum', period: cdk.Duration.minutes(5) }),
        threshold: 1,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        evaluationPeriods: 1,
        datapointsToAlarm: 1,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      })
    })

    // Email only once the app is live, so building the slot does not page anyone.
    if (app.live) {
      const email = new cwActions.SnsAction(props.alerts)
      this.noHealthyHostAlarm.addAlarmAction(email)
      this.target5xxAlarm.addAlarmAction(email)
      for (const alarm of this.logAlarms) alarm.addAlarmAction(email)
    }
  }
}
