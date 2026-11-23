import * as cdk from 'aws-cdk-lib'
import * as ecs from 'aws-cdk-lib/aws-ecs'
import * as iam from 'aws-cdk-lib/aws-iam'
import * as scheduler from 'aws-cdk-lib/aws-scheduler'
import * as ssm from 'aws-cdk-lib/aws-ssm'
import { Construct } from 'constructs'
import type { AppSpec } from '../apps'
import { SCHEDULED_TASK_GROUP, SCHEDULE_GROUP_NAME } from './job-alerts'

export interface JobScheduleProps {
  app: AppSpec
  job: string
  cluster: ecs.ICluster
  executionRole: iam.IRole
  taskRole: iam.IRole
  group: scheduler.CfnScheduleGroup
}

// Runs one app's job (for example `opendoor-cleanup`) every hour as an ECS task on the EC2 server.
//
// The task definition revision is pinned, never the bare family. The revision comes from the String
// parameter `/portfolio/<slug>/<job>-revision`, which the app's deploy script writes. CloudFormation
// reads it at each PortfolioApps deploy, so a revision registered later (even by a compromised deploy
// role, since RegisterTaskDefinition cannot be limited to one family) runs only after James's next
// infra deploy.
//
// Build this only for an app that is live: the parameter exists once its first deploy has written it,
// and a missing parameter would fail the whole PortfolioApps deploy.
export class JobSchedule extends Construct {
  public readonly schedule: scheduler.CfnSchedule
  public readonly role: iam.Role

  constructor(scope: Construct, id: string, props: JobScheduleProps) {
    super(scope, id)
    const { app, job, cluster } = props
    const stack = cdk.Stack.of(this)
    const family = `${app.slug}-${job}`

    // Only the scheduler, acting for this account, can assume the role (confused-deputy guard).
    this.role = new iam.Role(this, 'Role', {
      roleName: `${family}-schedule`,
      assumedBy: new iam.ServicePrincipal('scheduler.amazonaws.com', {
        conditions: {
          StringEquals: { 'aws:SourceAccount': stack.account },
          // Scheduler sends the schedule GROUP's ARN as aws:SourceArn, never the schedule's own.
          // Scoping this to one schedule would deny every run at AssumeRole. Each role still runs
          // only its own family (see the policy below).
          ArnEquals: {
            'aws:SourceArn': `arn:aws:scheduler:${stack.region}:${stack.account}:schedule-group/${SCHEDULE_GROUP_NAME}`,
          },
        },
      }),
      inlinePolicies: {
        run: new iam.PolicyDocument({
          statements: [
            // ":*" limits this to revisions of this one family: a bare "family*" would also match
            // a family such as `opendoor-cleanupx`.
            new iam.PolicyStatement({
              actions: ['ecs:RunTask'],
              resources: [`arn:aws:ecs:${stack.region}:${stack.account}:task-definition/${family}:*`],
              conditions: { ArnEquals: { 'ecs:cluster': cluster.clusterArn } },
            }),
            new iam.PolicyStatement({
              actions: ['iam:PassRole'],
              resources: [props.executionRole.roleArn, props.taskRole.roleArn],
              conditions: { StringEquals: { 'iam:PassedToService': 'ecs-tasks.amazonaws.com' } },
            }),
          ],
        }),
      },
    })

    const revision = ssm.StringParameter.valueForStringParameter(this, `/portfolio/${app.slug}/${job}-revision`)

    this.schedule = new scheduler.CfnSchedule(this, 'Schedule', {
      name: family,
      groupName: SCHEDULE_GROUP_NAME,
      scheduleExpression: 'rate(1 hour)',
      flexibleTimeWindow: { mode: 'OFF' },
      state: 'ENABLED',
      target: {
        arn: cluster.clusterArn,
        roleArn: this.role.roleArn,
        // The job runs again next hour, so a retry adds little. A task that starts and fails, or
        // that ECS stops as failed to start, sends an email (see JobAlerts). A placement failure
        // (RunTask returns `failures` and creates no task) may send none, and whether Scheduler
        // counts it in TargetErrorCount is unverified (the plan's Task 1 Step 3 observes it once).
        retryPolicy: { maximumRetryAttempts: 0 },
        ecsParameters: {
          taskDefinitionArn: `arn:aws:ecs:${stack.region}:${stack.account}:task-definition/${family}:${revision}`,
          launchType: 'EC2',
          // JobAlerts' email rules match tasks in this group.
          group: SCHEDULED_TASK_GROUP,
          taskCount: 1,
        },
      },
    })
    // The group must exist first, and the schedule is placed in it by name.
    this.schedule.addDependency(props.group)
  }
}
