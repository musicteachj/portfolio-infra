import * as cdk from 'aws-cdk-lib'
import * as ec2 from 'aws-cdk-lib/aws-ec2'
import * as ecs from 'aws-cdk-lib/aws-ecs'
import * as sns from 'aws-cdk-lib/aws-sns'
import * as ssm from 'aws-cdk-lib/aws-ssm'
import { DependencyGroup } from 'constructs'
import type { Construct } from 'constructs'
import { APPS } from './apps'
import type { AppSpec } from './apps'
import { CONFIG } from './config'
import { AppSlot } from './constructs/app-slot'
import { Edge } from './constructs/edge'
import { JobAlerts } from './constructs/job-alerts'
import { JobSchedule } from './constructs/job-schedule'
import { Postgres } from './constructs/postgres'
import { Server } from './constructs/server'
import { Firewall } from './constructs/waf'
import { PARAM } from './shared-params'

const CLUSTER_NAME = 'portfolio'

// Everything that can be torn down and rebuilt: the network, the server, and the cluster.
export interface AppsStackProps extends cdk.StackProps {
  // Tests pass their own list (for example with one app live). Defaults to the real list.
  apps?: readonly AppSpec[]
}

export class AppsStack extends cdk.Stack {
  public readonly vpc: ec2.Vpc
  public readonly cluster: ecs.Cluster
  public readonly server: Server
  public readonly alerts: sns.ITopic
  public readonly edge: Edge

  constructor(scope: Construct, id: string, props?: AppsStackProps) {
    super(scope, id, props)
    const apps = props?.apps ?? APPS

    this.vpc = new ec2.Vpc(this, 'Vpc', {
      ipAddresses: ec2.IpAddresses.cidr(CONFIG.vpcCidr),
      availabilityZones: [CONFIG.primaryAz, CONFIG.secondaryAz],
      natGateways: 0,
      subnetConfiguration: [{ name: 'public', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 }],
    })

    this.alerts = sns.Topic.fromTopicArn(
      this,
      'Alerts',
      ssm.StringParameter.valueForStringParameter(this, PARAM.alertsTopicArn),
    )

    this.cluster = new ecs.Cluster(this, 'Cluster', {
      clusterName: CLUSTER_NAME,
      vpc: this.vpc,
      containerInsightsV2: ecs.ContainerInsights.DISABLED,
    })

    // The gateway attachment and the public default routes: vpc.internetConnectivityEstablished
    // alone resolves to the gateway, not its attachment.
    const readyGroup = new DependencyGroup()
    for (const node of this.vpc.node.findAll()) {
      if (node instanceof ec2.CfnVPCGatewayAttachment || node instanceof ec2.CfnRoute) readyGroup.add(node)
    }

    this.server = new Server(this, 'Server', {
      vpc: this.vpc,
      dataVolumeId: ssm.StringParameter.valueForStringParameter(this, PARAM.dataVolumeId),
      alerts: this.alerts,
      internetReady: readyGroup,
      clusterName: CLUSTER_NAME,
    })
    // The cluster name in user data is a literal, so CloudFormation cannot infer the order.
    // The agent must find the cluster at first boot.
    this.server.instance.node.addDependency(this.cluster)

    new Postgres(this, 'Postgres', { cluster: this.cluster, server: this.server })

    this.edge = new Edge(this, 'Edge', {
      vpc: this.vpc,
      serverSecurityGroup: this.server.securityGroup,
      certificateArn: ssm.StringParameter.valueForStringParameter(this, PARAM.certificateArn),
    })
    new Firewall(this, 'Firewall', {
      alb: this.edge.alb,
      apps,
      anthropicRanges: [...CONFIG.anthropicRanges],
    })

    // Built from the account ID: the provider lives in the Baseline stack, which this one does not import.
    const oidcProviderArn = `arn:aws:iam::${this.account}:oidc-provider/token.actions.githubusercontent.com`
    const slots = new Map<string, AppSlot>()
    for (const app of apps) {
      const slot = new AppSlot(this, `Slot-${app.slug}`, {
        app,
        cluster: this.cluster,
        vpc: this.vpc,
        listener: this.edge.https,
        alerts: this.alerts,
        oidcProviderArn,
      })
      slots.set(app.slug, slot)
    }

    // The rules and alarms publish to the imported topic; its policy is in the Baseline stack.
    const jobAlerts = new JobAlerts(this, 'JobAlerts', { cluster: this.cluster, alb: this.edge.alb, alerts: this.alerts })

    // Only live apps get schedules: the revision parameter exists once the app's first deploy wrote it.
    for (const app of apps.filter((a) => a.live)) {
      const slot = slots.get(app.slug) as AppSlot
      for (const job of app.jobs) {
        new JobSchedule(this, `Job-${app.slug}-${job.name}`, {
          app,
          job: job.name,
          cluster: this.cluster,
          executionRole: slot.executionRole,
          taskRole: slot.taskRole,
          group: jobAlerts.scheduleGroup,
        })
      }
    }

    new ssm.StringParameter(this, 'VpcCidrParam', {
      parameterName: PARAM.vpcCidr,
      stringValue: CONFIG.vpcCidr,
    })
    new ssm.StringParameter(this, 'ClusterNameParam', {
      parameterName: PARAM.clusterName,
      stringValue: CLUSTER_NAME,
    })
  }
}
