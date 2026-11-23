import { join } from 'node:path'
import * as cdk from 'aws-cdk-lib'
import type * as acm from 'aws-cdk-lib/aws-certificatemanager'
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront'
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins'
import * as logs from 'aws-cdk-lib/aws-logs'
import * as s3 from 'aws-cdk-lib/aws-s3'
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment'
import * as ssm from 'aws-cdk-lib/aws-ssm'
import { Construct } from 'constructs'
import { APPS } from '../apps'
import { PARAM } from '../shared-params'

export interface FallbackSiteProps {
  certificate: acm.ICertificate
}

// A static "back shortly" page for each app host. Route 53 points an app's host here
// when its no-healthy-host alarm fires. The distribution and bucket are kept through
// stack deletion because the plan keeps the fallback site through any teardown.
// Deleting the LongLived stack therefore leaves the distribution, its aliases, its origin access
// control, and its function behind. Clean them up by hand before re-creating the stack, or the
// aliases and names will collide.
export class FallbackSite extends Construct {
  public readonly distribution: cloudfront.Distribution
  public readonly bucket: s3.Bucket

  constructor(scope: Construct, id: string, props: FallbackSiteProps) {
    super(scope, id)

    this.bucket = new s3.Bucket(this, 'Bucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    })

    const hostFunction = new cloudfront.Function(this, 'HostFunction', {
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromFile({
        filePath: join(import.meta.dirname, '../../fallback/function.js'),
      }),
    })

    this.distribution = new cloudfront.Distribution(this, 'Distribution', {
      comment: 'Fallback pages for the portfolio apps',
      domainNames: APPS.map((a) => a.host),
      certificate: props.certificate,
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(this.bucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        responseHeadersPolicy: cloudfront.ResponseHeadersPolicy.SECURITY_HEADERS,
        functionAssociations: [
          { function: hostFunction, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST },
        ],
      },
    })
    this.distribution.applyRemovalPolicy(cdk.RemovalPolicy.RETAIN)

    new s3deploy.BucketDeployment(this, 'Pages', {
      sources: [s3deploy.Source.asset(join(import.meta.dirname, '../../fallback/site'))],
      destinationBucket: this.bucket,
      distribution: this.distribution,
      distributionPaths: ['/*'],
      // The deployment Lambda's own logs follow the 14-day rule.
      logGroup: new logs.LogGroup(this, 'PagesLogGroup', {
        retention: logs.RetentionDays.TWO_WEEKS,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      }),
    })

    new ssm.StringParameter(this, 'DomainParam', {
      parameterName: PARAM.fallbackDomain,
      stringValue: this.distribution.distributionDomainName,
    })
  }
}
