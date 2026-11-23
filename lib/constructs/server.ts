import * as cdk from 'aws-cdk-lib'
import { Validations } from 'aws-cdk-lib'
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch'
import * as actions from 'aws-cdk-lib/aws-cloudwatch-actions'
import * as ec2 from 'aws-cdk-lib/aws-ec2'
import * as iam from 'aws-cdk-lib/aws-iam'
import type * as sns from 'aws-cdk-lib/aws-sns'
import { Construct } from 'constructs'
import type * as constructs from 'constructs'
import { CONFIG } from '../config'
import { bootScript } from './user-data'

// A literal ImageId with no region map and no SSM parameter, so a deploy can never
// pick up a new AMI and replace the server.
function fixedImage(userData: ec2.UserData): ec2.IMachineImage {
  return {
    getImage: () => ({ imageId: CONFIG.amiId, osType: ec2.OperatingSystemType.LINUX, userData }),
  }
}

export interface ServerProps {
  vpc: ec2.IVpc
  /** May be a CDK token (an SSM parameter value). */
  dataVolumeId: string
  alerts: sns.ITopic
  /** The VPC's internet gateway attachment (plus the public default routes). */
  internetReady: constructs.IDependable
  clusterName: string
}

// The one server that runs every app. It must never be replaced by a deploy:
// a fixed AMI, user data that does not cause replacement, and a retained data volume.
export class Server extends Construct {
  public readonly instance: ec2.Instance
  public readonly securityGroup: ec2.SecurityGroup
  public readonly elasticIp: ec2.CfnEIP

  constructor(scope: Construct, id: string, props: ServerProps) {
    super(scope, id)
    const region = cdk.Stack.of(this).region

    // The load balancer's ingress (TCP 32768-65535) is added in the load balancer task.
    this.securityGroup = new ec2.SecurityGroup(this, 'SecurityGroup', {
      vpc: props.vpc,
      description: 'Portfolio server: no SSH, no public ingress',
      allowAllOutbound: true,
    })

    const userData = ec2.UserData.forLinux()
    userData.addCommands(
      ...bootScript({ clusterName: props.clusterName, dataVolumeId: props.dataVolumeId, region }),
    )

    this.instance = new ec2.Instance(this, 'Instance', {
      vpc: props.vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC, availabilityZones: [CONFIG.primaryAz] },
      instanceType: new ec2.InstanceType(CONFIG.instanceType),
      machineImage: fixedImage(userData),
      creditSpecification: ec2.CpuCredits.STANDARD,
      securityGroup: this.securityGroup,
      blockDevices: [
        {
          deviceName: '/dev/xvda',
          volume: ec2.BlockDeviceVolume.ebs(30, {
            volumeType: ec2.EbsDeviceVolumeType.GP3,
            encrypted: true,
          }),
        },
      ],
      userData,
      // Editing user data is still an in-place stop and start of the server (a few minutes
      // down), and the new script does not re-run: cloud-init runs once per instance.
      userDataCausesReplacement: false,
      // Set directly on the instance: changing these is an in-place update. Do not set
      // requireImdsv2 or add a launch template: LaunchTemplate on AWS::EC2::Instance is
      // replace-on-update.
      httpTokens: ec2.HttpTokens.REQUIRED,
      httpPutResponseHopLimit: 1,
      httpEndpoint: true,
    })

    const role = this.instance.role
    for (const name of [
      'service-role/AmazonEC2ContainerServiceforEC2Role',
      'AmazonSSMManagedInstanceCore',
      'CloudWatchAgentServerPolicy',
    ]) {
      role.addManagedPolicy(iam.ManagedPolicy.fromAwsManagedPolicyName(name))
    }

    // The managed AmazonSSMManagedInstanceCore policy allows reading every SSM parameter. The ECS agent
    // fetches task secrets with each app's execution role, never the instance role, so deny the
    // instance role any read of the app parameters.
    this.instance.addToRolePolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.DENY,
        actions: ['ssm:GetParameter', 'ssm:GetParameters', 'ssm:GetParametersByPath', 'ssm:GetParameterHistory'],
        resources: [cdk.Stack.of(this).formatArn({ service: 'ssm', resource: 'parameter', resourceName: 'portfolio/*' })],
      }),
    )

    this.elasticIp = new ec2.CfnEIP(this, 'ElasticIp', { domain: 'vpc' })
    const cfnInstance = this.instance.node.defaultChild as ec2.CfnInstance
    // Without the gateway attachment, delete can detach the gateway while the instance holds
    // a public address, and boot could run dnf before a default route exists.
    this.instance.node.addDependency(props.internetReady)
    this.elasticIp.node.addDependency(props.internetReady)
    Validations.of(cfnInstance).acknowledge({
      id: 'CloudFormation-Validate::W9010',
      reason: 'AMI pinned by ID on purpose so a deploy never replaces the server',
    })

    const association = new ec2.CfnEIPAssociation(this, 'ElasticIpAssociation', {
      allocationId: this.elasticIp.attrAllocationId,
      instanceId: this.instance.instanceId,
    })
    association.node.addDependency(props.internetReady)

    new ec2.CfnVolumeAttachment(this, 'DataVolumeAttachment', {
      device: '/dev/sdf',
      instanceId: this.instance.instanceId,
      volumeId: props.dataVolumeId,
    })

    this.addAlarms(props.alerts)
  }

  private addAlarms(alerts: sns.ITopic): void {
    const InstanceId = this.instance.instanceId
    const snsAction = new actions.SnsAction(alerts)

    const make = (
      id: string,
      alarmName: string,
      metric: cloudwatch.Metric,
      opts: Partial<cloudwatch.AlarmProps> & Pick<cloudwatch.AlarmProps, 'threshold' | 'comparisonOperator'>,
    ): cloudwatch.Alarm => {
      const alarm = new cloudwatch.Alarm(this, id, {
        alarmName: `portfolio-server-${alarmName}`,
        metric,
        evaluationPeriods: 2,
        datapointsToAlarm: 2,
        ...opts,
      })
      alarm.addAlarmAction(snsAction)
      alarm.addOkAction(snsAction)
      return alarm
    }

    const ec2Metric = (metricName: string, statistic: string, period: cdk.Duration) =>
      new cloudwatch.Metric({
        namespace: 'AWS/EC2',
        metricName,
        dimensionsMap: { InstanceId },
        statistic,
        period,
      })

    const system = make('SystemStatusAlarm', 'status-check-system', ec2Metric('StatusCheckFailed_System', 'Maximum', cdk.Duration.minutes(1)), {
      threshold: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
    })
    system.addAlarmAction(new actions.Ec2Action(actions.Ec2InstanceAction.RECOVER))

    const instance = make('InstanceStatusAlarm', 'status-check-instance', ec2Metric('StatusCheckFailed_Instance', 'Maximum', cdk.Duration.minutes(1)), {
      threshold: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
    })
    instance.addAlarmAction(new actions.Ec2Action(actions.Ec2InstanceAction.REBOOT))

    make('CpuCreditAlarm', 'cpu-credits-low', ec2Metric('CPUCreditBalance', 'Minimum', cdk.Duration.minutes(5)), {
      threshold: 100,
      comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD,
      evaluationPeriods: 1,
      datapointsToAlarm: 1,
    })

    make(
      'MemoryAlarm',
      'memory-high',
      new cloudwatch.Metric({
        namespace: 'CWAgent',
        metricName: 'mem_used_percent',
        dimensionsMap: { InstanceId },
        statistic: 'Average',
        period: cdk.Duration.minutes(5),
      }),
      { threshold: 85, comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD },
    )

    // The agent drops the device dimension, so these are exactly its dimensions.
    // An unmounted /data publishes nothing, which should alarm.
    make(
      'DataDiskAlarm',
      'data-disk-high',
      new cloudwatch.Metric({
        namespace: 'CWAgent',
        metricName: 'disk_used_percent',
        dimensionsMap: { InstanceId, path: '/data', fstype: 'xfs' },
        statistic: 'Average',
        period: cdk.Duration.minutes(5),
      }),
      {
        threshold: 80,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.BREACHING,
      },
    )

    make(
      'RootDiskAlarm',
      'root-disk-high',
      new cloudwatch.Metric({
        namespace: 'CWAgent',
        metricName: 'disk_used_percent',
        dimensionsMap: { InstanceId, path: '/', fstype: 'xfs' },
        statistic: 'Average',
        period: cdk.Duration.minutes(5),
      }),
      {
        threshold: 80,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      },
    )
  }
}
