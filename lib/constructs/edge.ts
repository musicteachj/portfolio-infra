import * as cdk from 'aws-cdk-lib'
import * as ec2 from 'aws-cdk-lib/aws-ec2'
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2'
import * as s3 from 'aws-cdk-lib/aws-s3'
import * as ssm from 'aws-cdk-lib/aws-ssm'
import { Construct } from 'constructs'
import { PARAM } from '../shared-params'

export interface EdgeProps {
  vpc: ec2.IVpc
  serverSecurityGroup: ec2.ISecurityGroup
  certificateArn: string
}

// The public front door: one load balancer, HTTPS only, unknown hosts get a 404.
export class Edge extends Construct {
  public readonly alb: elbv2.ApplicationLoadBalancer
  public readonly https: elbv2.ApplicationListener

  constructor(scope: Construct, id: string, props: EdgeProps) {
    super(scope, id)

    this.alb = new elbv2.ApplicationLoadBalancer(this, 'Alb', {
      vpc: props.vpc,
      internetFacing: true,
      ipAddressType: elbv2.IpAddressType.IPV4,
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      idleTimeout: cdk.Duration.seconds(120),
      dropInvalidHeaderFields: true,
    })

    // ALB access logs require SSE-S3. The default RETAIN policy leaves an orphaned bucket
    // that empties itself through the lifecycle rule.
    const logs = new s3.Bucket(this, 'AccessLogs', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      lifecycleRules: [{ expiration: cdk.Duration.days(14) }],
    })
    this.alb.logAccessLogs(logs, 'alb')

    this.alb.addListener('Http', {
      port: 80,
      open: true,
      defaultAction: elbv2.ListenerAction.redirect({
        protocol: 'HTTPS',
        port: '443',
        permanent: true,
      }),
    })

    this.https = this.alb.addListener('Https', {
      port: 443,
      open: true,
      sslPolicy: elbv2.SslPolicy.RECOMMENDED_TLS, // ELBSecurityPolicy-TLS13-1-2-2021-06
      certificates: [elbv2.ListenerCertificate.fromArn(props.certificateArn)],
      defaultAction: elbv2.ListenerAction.fixedResponse(404, {
        contentType: 'text/plain',
        messageBody: 'Not found',
      }),
    })

    // The ECS agent publishes containers on dynamic host ports.
    props.serverSecurityGroup.connections.allowFrom(
      this.alb,
      ec2.Port.tcpRange(32768, 65535),
      'ECS dynamic host ports from the load balancer',
    )

    new ssm.StringParameter(this, 'DnsNameParam', {
      parameterName: PARAM.albDnsName,
      stringValue: this.alb.loadBalancerDnsName,
    })
    new ssm.StringParameter(this, 'ZoneIdParam', {
      parameterName: PARAM.albZoneId,
      stringValue: this.alb.loadBalancerCanonicalHostedZoneId,
    })
  }
}
