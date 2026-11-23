import * as cdk from 'aws-cdk-lib'
import * as ecs from 'aws-cdk-lib/aws-ecs'
import * as logs from 'aws-cdk-lib/aws-logs'
import * as ssm from 'aws-cdk-lib/aws-ssm'
import { Construct } from 'constructs'
import type * as constructs from 'constructs'
import { DATA_MOUNTED_ATTRIBUTE, DATA_MOUNTED_VALUE } from './user-data'

// Multi-arch index digest of pgvector/pgvector:pg17, looked up 2026-11-22 with
// `docker buildx imagetools inspect pgvector/pgvector:pg17`.
// PostgreSQL 17.12 and pgvector 0.8.7 on Debian 12 (the postgres user is uid 999).
const POSTGRES_IMAGE =
  'pgvector/pgvector:pg17@sha256:b513c48566e4777cd3370451400000c78eda6a08131d68f4c31d4a76f27bd8fd'

// The Docker bridge address of the host: reachable by every bridge-mode app container,
// and not by anything outside the server.
const BRIDGE_ADDRESS = '172.17.0.1'
const PASSWORD_PARAMETER = '/portfolio/postgres/superuser-password'

export interface PostgresProps {
  cluster: ecs.ICluster
  /** The server must exist before the service, so the agent can place the task. */
  server: constructs.IDependable
}

// PostgreSQL 17 with pgvector, as a single task on the server, with its data on the retained volume.
// Apps reach it at 172.17.0.1:5432 (documented in docs/secrets.md, not exported).
export class Postgres extends Construct {
  public readonly taskDefinition: ecs.Ec2TaskDefinition
  public readonly service: ecs.CfnService

  constructor(scope: Construct, id: string, props: PostgresProps) {
    super(scope, id)

    this.taskDefinition = new ecs.Ec2TaskDefinition(this, 'TaskDefinition', {
      family: 'postgres',
      networkMode: ecs.NetworkMode.HOST,
      volumes: [{ name: 'pgdata', host: { sourcePath: '/data/postgres' } }],
    })

    const logGroup = new logs.LogGroup(this, 'LogGroup', {
      logGroupName: '/portfolio/postgres',
      retention: logs.RetentionDays.TWO_WEEKS,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    })

    const password = ssm.StringParameter.fromSecureStringParameterAttributes(this, 'SuperuserPassword', {
      parameterName: PASSWORD_PARAMETER,
    })

    const linuxParameters = new ecs.LinuxParameters(this, 'LinuxParameters')
    linuxParameters.dropCapabilities(ecs.Capability.ALL)
    linuxParameters.addTmpfs(
      { containerPath: '/var/run/postgresql', size: 64 },
      { containerPath: '/tmp', size: 64 },
    )

    const container = this.taskDefinition.addContainer('postgres', {
      image: ecs.ContainerImage.fromRegistry(POSTGRES_IMAGE),
      user: '999:999',
      command: [
        'postgres',
        '-c',
        `listen_addresses=${BRIDGE_ADDRESS}`,
        '-c',
        'password_encryption=scram-sha-256',
        '-c',
        'log_statement=none',
      ],
      environment: { POSTGRES_INITDB_ARGS: '--auth-host=scram-sha-256' },
      secrets: { POSTGRES_PASSWORD: ecs.Secret.fromSsmParameter(password) },
      readonlyRootFilesystem: true,
      linuxParameters,
      dockerSecurityOptions: ['no-new-privileges'],
      privileged: false,
      stopTimeout: cdk.Duration.seconds(120),
      memoryReservationMiB: 256,
      memoryLimitMiB: 512,
      healthCheck: {
        command: ['CMD-SHELL', `pg_isready -h ${BRIDGE_ADDRESS} -U postgres`],
        interval: cdk.Duration.seconds(10),
        timeout: cdk.Duration.seconds(5),
        retries: 5,
        // Long, so a slow first initdb on a credit-limited instance is never killed halfway.
        startPeriod: cdk.Duration.seconds(180),
      },
      logging: ecs.LogDrivers.awsLogs({ logGroup, streamPrefix: 'postgres' }),
    })
    container.addMountPoints({
      sourceVolume: 'pgdata',
      containerPath: '/var/lib/postgresql/data',
      readOnly: false,
    })

    // L1: the L2 Ec2Service expects capacity that CDK manages, and this cluster's capacity
    // is the standalone server. Two copies on one data folder would corrupt it, so never overlap.
    this.service = new ecs.CfnService(this, 'Service', {
      serviceName: 'postgres',
      cluster: props.cluster.clusterName,
      taskDefinition: this.taskDefinition.taskDefinitionArn,
      launchType: 'EC2',
      desiredCount: 1,
      schedulingStrategy: 'REPLICA',
      deploymentConfiguration: {
        minimumHealthyPercent: 0,
        maximumPercent: 100,
        // The deployment circuit breaker is explicitly off (not omitted, so an update also clears a previously
        // enabled one). On a fresh stack this service is created before the server's ECS agent registers (about
        // 3 minutes of boot), and the breaker counts "no container instances" as failed launches, so it failed the
        // first deployment on 2026-11-22. CloudFormation now waits for the server to join and the task to be
        // healthy. Trade-offs: a crash loop no longer fails fast, though each stop emails the alert address
        // through the portfolio-postgres-stopped rule; and a placement that can never succeed (for example
        // data-mounted stuck at false) stops no task, so it sends no email and the stack waits until
        // CloudFormation's stabilization limit. Check the service events if a deploy hangs.
        deploymentCircuitBreaker: { enable: false, rollback: false },
      },
      // Never start where /data is not really mounted: it would initialize a database on the root disk.
      // The attribute is re-evaluated on every boot, before ECS starts (portfolio-data-mounted-attribute.service):
      // it is "true" only if /data is a mount point at that moment, and "false" otherwise.
      placementConstraints: [
        { type: 'memberOf', expression: `attribute:${DATA_MOUNTED_ATTRIBUTE} == ${DATA_MOUNTED_VALUE}` },
      ],
    })
    this.service.node.addDependency(props.server)
  }
}
