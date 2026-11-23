import * as cdk from 'aws-cdk-lib'
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch'
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions'
import * as ecs from 'aws-cdk-lib/aws-ecs'
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2'
import * as events from 'aws-cdk-lib/aws-events'
import * as targets from 'aws-cdk-lib/aws-events-targets'
import * as scheduler from 'aws-cdk-lib/aws-scheduler'
import * as sns from 'aws-cdk-lib/aws-sns'
import { Construct } from 'constructs'

export const SCHEDULE_GROUP_NAME = 'portfolio-jobs'
export const SCHEDULED_TASK_GROUP = 'scheduled'

export interface JobAlertsProps {
  cluster: ecs.ICluster
  alb: elbv2.IApplicationLoadBalancer
  alerts: sns.ITopic
}

// Email alerts for scheduled jobs and for load balancer errors.
//
// Phase 3 relies on two names here:
//   - the Scheduler schedule group `portfolio-jobs` (every app's hourly job goes in it), and
//   - the ECS task group `scheduled` (every scheduled task must be started with `group: 'scheduled'`,
//     because the failure rules below match on it).
//
// The SNS topic is imported by ARN, so it cannot carry a policy here. The policy that lets
// events.amazonaws.com and cloudwatch.amazonaws.com publish lives on the topic in the Baseline stack.
export class JobAlerts extends Construct {
  // Each app's JobSchedule is created in this group and depends on it.
  public readonly scheduleGroup: scheduler.CfnScheduleGroup

  constructor(scope: Construct, id: string, props: JobAlertsProps) {
    super(scope, id)
    const { cluster, alb, alerts } = props
    const topic = new cwActions.SnsAction(alerts)

    const message = (headline: string) =>
      events.RuleTargetInput.fromText(
        [
          headline,
          '',
          `Task definition: ${events.EventField.fromPath('$.detail.taskDefinitionArn')}`,
          `Cluster: ${events.EventField.fromPath('$.detail.clusterArn')}`,
          `Task: ${events.EventField.fromPath('$.detail.taskArn')}`,
          `Stop code: ${events.EventField.fromPath('$.detail.stopCode')}`,
          `Reason: ${events.EventField.fromPath('$.detail.stoppedReason')}`,
          `Exit code of the first container: ${events.EventField.fromPath('$.detail.containers[0].exitCode')}`,
          `Time: ${events.EventField.fromPath('$.time')}`,
        ].join('\n'),
      )

    const common = {
      source: ['aws.ecs'],
      detailType: ['ECS Task State Change'],
    }

    const failed = new events.Rule(this, 'JobFailed', {
      ruleName: 'portfolio-scheduled-job-failed',
      description: 'A scheduled job exited with a non-zero code',
      eventPattern: {
        ...common,
        detail: {
          clusterArn: [cluster.clusterArn],
          group: [SCHEDULED_TASK_GROUP],
          lastStatus: ['STOPPED'],
          containers: { exitCode: [{ 'anything-but': 0 }] },
        },
      },
      targets: [new targets.SnsTopic(alerts, { message: message('A scheduled job failed: it exited with a non-zero code.') })],
    })

    const failedToStart = new events.Rule(this, 'JobFailedToStart', {
      ruleName: 'portfolio-scheduled-job-failed-to-start',
      description: 'A scheduled job could not be started',
      eventPattern: {
        ...common,
        detail: {
          clusterArn: [cluster.clusterArn],
          group: [SCHEDULED_TASK_GROUP],
          lastStatus: ['STOPPED'],
          stopCode: ['TaskFailedToStart'],
        },
      },
      targets: [new targets.SnsTopic(alerts, { message: message('A scheduled job could not start.') })],
    })

    // PostgreSQL runs as the ECS service `postgres`, so its tasks are in the group `service:postgres`.
    // Any stop sends one email, and that includes a deploy: deploys stop the old task and then start
    // the new one (stop-then-start), so expect one email per deploy of PostgreSQL.
    const postgresStopped = new events.Rule(this, 'PostgresStopped', {
      ruleName: 'portfolio-postgres-stopped',
      description: 'The PostgreSQL task stopped',
      eventPattern: {
        ...common,
        detail: {
          clusterArn: [cluster.clusterArn],
          group: ['service:postgres'],
          lastStatus: ['STOPPED'],
        },
      },
      targets: [new targets.SnsTopic(alerts, { message: message('The PostgreSQL task stopped. A deploy also sends this, because it stops the old task before it starts the new one.') })],
    })

    // The topic is imported by a token ARN, so its environment cannot be resolved. The topic is in
    // this account and region, so the warning does not apply.
    for (const rule of [failed, failedToStart, postgresStopped]) {
      cdk.Annotations.of(rule).acknowledgeWarning('@aws-cdk/aws-events:ruleUnresolvedEnvironment')
    }

    this.scheduleGroup = new scheduler.CfnScheduleGroup(this, 'ScheduleGroup', { name: SCHEDULE_GROUP_NAME })

    const withActions = (alarm: cloudwatch.Alarm) => {
      alarm.addAlarmAction(topic)
      alarm.addOkAction(topic)
    }

    withActions(new cloudwatch.Alarm(this, 'TargetErrors', {
      alarmName: 'portfolio-jobs-target-errors',
      alarmDescription: 'The scheduler could not launch a scheduled job',
      metric: new cloudwatch.Metric({
        namespace: 'AWS/Scheduler',
        metricName: 'TargetErrorCount',
        dimensionsMap: { ScheduleGroup: SCHEDULE_GROUP_NAME },
        statistic: 'Sum',
        period: cdk.Duration.minutes(5),
      }),
      threshold: 0,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
      evaluationPeriods: 1,
      datapointsToAlarm: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    }))

    withActions(new cloudwatch.Alarm(this, 'Alb5xx', {
      alarmName: 'portfolio-alb-5xx',
      alarmDescription: 'The load balancer itself is returning 5xx errors',
      metric: alb.metrics.httpCodeElb(elbv2.HttpCodeElb.ELB_5XX_COUNT, {
        statistic: 'Sum',
        period: cdk.Duration.minutes(5),
      }),
      threshold: 10,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      evaluationPeriods: 2,
      datapointsToAlarm: 2,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    }))
  }
}
