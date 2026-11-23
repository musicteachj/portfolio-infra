import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2'
import * as wafv2 from 'aws-cdk-lib/aws-wafv2'
import { Construct } from 'constructs'
import type { AppSpec } from '../apps'

export interface FirewallProps {
  alb: elbv2.IApplicationLoadBalancer
  apps: readonly AppSpec[]
  anthropicRanges: string[]
}

const WINDOW_SECONDS = 300
const NO_TRANSFORM = [{ priority: 0, type: 'NONE' }]
// The path is decoded, normalized, and lowercased before the regexes run, so /MCP, /mcp/, and
// /%6Dcp cannot slip past them. The patterns in apps.ts are lowercase for this reason.
const PATH_TRANSFORMS = [
  { priority: 0, type: 'URL_DECODE' },
  { priority: 1, type: 'NORMALIZE_PATH' },
  { priority: 2, type: 'LOWERCASE' },
]

// Three rate limits per address, no managed rule groups, and no WAF logging (cost).
export class Firewall extends Construct {
  constructor(scope: Construct, id: string, props: FirewallProps) {
    super(scope, id)

    const anthropic = new wafv2.CfnIPSet(this, 'Anthropic', {
      name: 'portfolio-anthropic',
      scope: 'REGIONAL',
      ipAddressVersion: 'IPV4',
      addresses: props.anthropicRanges,
    })

    const expensive = new wafv2.CfnRegexPatternSet(this, 'ExpensivePaths', {
      name: 'portfolio-expensive-paths',
      scope: 'REGIONAL',
      regularExpressionList: props.apps.flatMap((a) => a.expensivePaths),
    })

    const fromAnthropic: wafv2.CfnWebACL.StatementProperty = {
      ipSetReferenceStatement: { arn: anthropic.attrArn },
    }
    const notAnthropic: wafv2.CfnWebACL.StatementProperty = {
      notStatement: { statement: fromAnthropic },
    }

    const rateRule = (
      name: string,
      priority: number,
      limit: number,
      scopeDown: wafv2.CfnWebACL.StatementProperty,
    ): wafv2.CfnWebACL.RuleProperty => ({
      name,
      priority,
      action: { block: {} },
      statement: {
        rateBasedStatement: {
          limit,
          evaluationWindowSec: WINDOW_SECONDS,
          aggregateKeyType: 'IP',
          scopeDownStatement: scopeDown,
        },
      },
      visibilityConfig: { cloudWatchMetricsEnabled: true, sampledRequestsEnabled: true, metricName: name },
    })

    const acl = new wafv2.CfnWebACL(this, 'Acl', {
      name: 'portfolio',
      scope: 'REGIONAL',
      defaultAction: { allow: {} },
      visibilityConfig: { cloudWatchMetricsEnabled: true, sampledRequestsEnabled: true, metricName: 'portfolio' },
      rules: [
        rateRule('general-per-ip', 0, 2000, notAnthropic),
        rateRule('expensive-posts-per-ip', 1, 100, {
          andStatement: {
            statements: [
              {
                byteMatchStatement: {
                  fieldToMatch: { method: {} },
                  positionalConstraint: 'EXACTLY',
                  searchString: 'POST',
                  textTransformations: NO_TRANSFORM,
                },
              },
              {
                regexPatternSetReferenceStatement: {
                  arn: expensive.attrArn,
                  fieldToMatch: { uriPath: {} },
                  textTransformations: PATH_TRANSFORMS,
                },
              },
              notAnthropic,
            ],
          },
        }),
        rateRule('anthropic-per-ip', 2, 3000, fromAnthropic),
      ],
    })

    new wafv2.CfnWebACLAssociation(this, 'Association', {
      resourceArn: props.alb.loadBalancerArn,
      webAclArn: acl.attrArn,
    })
  }
}
