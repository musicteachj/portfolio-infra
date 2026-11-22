import * as cdk from 'aws-cdk-lib'
import * as acm from 'aws-cdk-lib/aws-certificatemanager'
import * as dlm from 'aws-cdk-lib/aws-dlm'
import * as ec2 from 'aws-cdk-lib/aws-ec2'
import * as iam from 'aws-cdk-lib/aws-iam'
import * as route53 from 'aws-cdk-lib/aws-route53'
import * as ssm from 'aws-cdk-lib/aws-ssm'
import type { Construct } from 'constructs'
import { CONFIG } from './config'
import { PARAM } from './shared-params'

// Things that must outlive the Apps stack: the wildcard certificate and the
// data volume with its snapshots. The fallback site and the per-app failover
// records are added here later.
export class LongLivedStack extends cdk.Stack {
  public readonly certificate: acm.Certificate
  public readonly dataVolume: ec2.Volume

  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props)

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
    new dlm.CfnLifecyclePolicy(this, 'DailySnapshots', {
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

    new ssm.StringParameter(this, 'CertificateArnParam', {
      parameterName: PARAM.certificateArn,
      stringValue: this.certificate.certificateArn,
    })
    new ssm.StringParameter(this, 'DataVolumeIdParam', {
      parameterName: PARAM.dataVolumeId,
      stringValue: this.dataVolume.volumeId,
    })
  }
}
