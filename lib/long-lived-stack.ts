import * as cdk from 'aws-cdk-lib'
import * as acm from 'aws-cdk-lib/aws-certificatemanager'
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch'
import * as actions from 'aws-cdk-lib/aws-cloudwatch-actions'
import * as dlm from 'aws-cdk-lib/aws-dlm'
import * as ec2 from 'aws-cdk-lib/aws-ec2'
import * as iam from 'aws-cdk-lib/aws-iam'
import * as route53 from 'aws-cdk-lib/aws-route53'
import * as sns from 'aws-cdk-lib/aws-sns'
import * as ssm from 'aws-cdk-lib/aws-ssm'
import type { Construct } from 'constructs'
import { APPS, type AppSpec } from './apps'
import { CONFIG } from './config'
import { FailoverRecord } from './constructs/failover-record'
import { FallbackSite } from './constructs/fallback-site'
import { PARAM } from './shared-params'

// Things that must outlive the Apps stack: the wildcard certificate and the
// data volume with its snapshots, plus the fallback site and the per-app failover
// records. This stack deploys before Apps, so it reads the load balancer's SSM
// parameters only when some app is live (and by then Apps exists).
export interface LongLivedStackProps extends cdk.StackProps {
  apps?: readonly AppSpec[]
}

export class LongLivedStack extends cdk.Stack {
  public readonly certificate: acm.Certificate
  public readonly dataVolume: ec2.Volume

  constructor(scope: Construct, id: string, props?: LongLivedStackProps) {
    super(scope, id, props)
    const apps = props?.apps ?? APPS

    const zone = route53.HostedZone.fromHostedZoneAttributes(this, 'Zone', {
      hostedZoneId: CONFIG.hostedZoneId,
      zoneName: CONFIG.domain,
    })

    this.certificate = new acm.Certificate(this, 'WildcardCertificate', {
      domainName: `*.${CONFIG.domain}`,
      validation: acm.CertificateValidation.fromDns(zone),
    })
    this.certificate.applyRemovalPolicy(cdk.RemovalPolicy.RETAIN)

    // The data volume holds app data and is kept through stack deletion and replacement.
    this.dataVolume = new ec2.Volume(this, 'DataVolume', {
      availabilityZone: CONFIG.primaryAz,
      size: cdk.Size.gibibytes(20),
      volumeType: ec2.EbsDeviceVolumeType.GP3,
      encrypted: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    })
    cdk.Tags.of(this.dataVolume).add('Name', 'portfolio-data')
    cdk.Tags.of(this.dataVolume).add('portfolio:data', 'true')

    // Daily snapshots at 08:00 UTC (overnight US Eastern), keeping the last 7.
    const dlmRole = new iam.Role(this, 'SnapshotRole', {
      assumedBy: new iam.ServicePrincipal('dlm.amazonaws.com'),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSDataLifecycleManagerServiceRole'),
      ],
    })
    const snapshotPolicy = new dlm.CfnLifecyclePolicy(this, 'DailySnapshots', {
      description: 'Daily snapshots of the portfolio data volume keep 7',
      state: 'ENABLED',
      executionRoleArn: dlmRole.roleArn,
      policyDetails: {
        resourceTypes: ['VOLUME'],
        targetTags: [{ key: 'portfolio:data', value: 'true' }],
        schedules: [
          {
            name: 'daily',
            createRule: { interval: 24, intervalUnit: 'HOURS', times: ['08:00'] },
            retainRule: { count: 7 },
            copyTags: true,
          },
        ],
      },
    })

    // Baseline deploys first, so the alerts topic parameter exists.
    const alerts = sns.Topic.fromTopicArn(
      this,
      'Alerts',
      ssm.StringParameter.valueForStringParameter(this, PARAM.alertsTopicArn),
    )
    const snapshotAlarm = new cloudwatch.Alarm(this, 'SnapshotFailedAlarm', {
      alarmName: 'portfolio-data-snapshot-failed',
      alarmDescription: 'A daily snapshot of the data volume failed',
      metric: new cloudwatch.Metric({
        namespace: 'AWS/EBS',
        metricName: 'SnapshotsCreateFailed',
        dimensionsMap: { DLMPolicyId: snapshotPolicy.ref },
        statistic: 'Sum',
        period: cdk.Duration.hours(1),
      }),
      threshold: 0,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
      evaluationPeriods: 1,
      datapointsToAlarm: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    })
    snapshotAlarm.addAlarmAction(new actions.SnsAction(alerts))
    snapshotAlarm.addOkAction(new actions.SnsAction(alerts))

    new ssm.StringParameter(this, 'CertificateArnParam', {
      parameterName: PARAM.certificateArn,
      stringValue: this.certificate.certificateArn,
    })
    new ssm.StringParameter(this, 'DataVolumeIdParam', {
      parameterName: PARAM.dataVolumeId,
      stringValue: this.dataVolume.volumeId,
    })

    const fallback = new FallbackSite(this, 'FallbackSite', { certificate: this.certificate })

    const liveApps = apps.filter((a) => a.live)
    if (liveApps.length > 0) {
      const albDnsName = ssm.StringParameter.valueForStringParameter(this, PARAM.albDnsName)
      const albZoneId = ssm.StringParameter.valueForStringParameter(this, PARAM.albZoneId)
      for (const app of liveApps) {
        new FailoverRecord(this, `Failover-${app.slug}`, {
          zone,
          app,
          albDnsName,
          albZoneId,
          fallback: fallback.distribution,
        })
      }
    }
  }
}
