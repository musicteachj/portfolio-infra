import * as cdk from 'aws-cdk-lib'
import { Template } from 'aws-cdk-lib/assertions'
import { beforeAll, describe, expect, it } from 'vitest'
import { APPS } from '../lib/apps'
import { AppsStack } from '../lib/apps-stack'
import { CONFIG } from '../lib/config'

const env = { account: '111111111111', region: 'us-east-1' }

let t: Template

beforeAll(() => {
  const app = new cdk.App()
  t = Template.fromStack(new AppsStack(app, 'TestApps', { env }))
})

function one(type: string): { id: string; props: Record<string, any> } {
  const found = Object.entries(t.findResources(type))
  expect(found).toHaveLength(1)
  return { id: found[0][0], props: (found[0][1] as any).Properties }
}

const rules = (): any[] => one('AWS::WAFv2::WebACL').props.Rules
const notAnthropic = () => ({
  NotStatement: { Statement: { IPSetReferenceStatement: { Arn: { 'Fn::GetAtt': [one('AWS::WAFv2::IPSet').id, 'Arn'] } } } },
})

describe('Firewall', () => {
  it('has three rate rules and no managed rule groups', () => {
    const acl = one('AWS::WAFv2::WebACL').props
    expect(acl.Scope).toBe('REGIONAL')
    expect(acl.DefaultAction).toEqual({ Allow: {} })
    expect(acl.VisibilityConfig).toEqual({
      CloudWatchMetricsEnabled: true,
      SampledRequestsEnabled: true,
      MetricName: 'portfolio',
    })
    expect(rules()).toHaveLength(3)
    for (const r of rules()) {
      expect(r.Action).toEqual({ Block: {} })
      expect(r.Statement.RateBasedStatement.EvaluationWindowSec).toBe(300)
      expect(r.Statement.RateBasedStatement.AggregateKeyType).toBe('IP')
      expect(r.VisibilityConfig.CloudWatchMetricsEnabled).toBe(true)
      expect(r.VisibilityConfig.SampledRequestsEnabled).toBe(true)
    }
    expect(JSON.stringify(t.toJSON())).not.toContain('ManagedRuleGroupStatement')
    t.resourceCountIs('AWS::WAFv2::LoggingConfiguration', 0)
  })

  it('limits each address to 2,000 requests, Anthropic aside', () => {
    const r = rules()[0]
    expect(r.Priority).toBe(0)
    expect(r.Statement.RateBasedStatement.Limit).toBe(2000)
    expect(r.Statement.RateBasedStatement.ScopeDownStatement).toEqual(notAnthropic())
    const set = one('AWS::WAFv2::IPSet').props
    expect(set.Scope).toBe('REGIONAL')
    expect(set.IPAddressVersion).toBe('IPV4')
    expect(set.Addresses).toEqual(CONFIG.anthropicRanges)
  })

  it('limits expensive POSTs to 100, Anthropic aside', () => {
    const r = rules()[1]
    expect(r.Priority).toBe(1)
    const rate = r.Statement.RateBasedStatement
    expect(rate.Limit).toBe(100)
    const regexId = one('AWS::WAFv2::RegexPatternSet').id
    expect(rate.ScopeDownStatement).toEqual({
      AndStatement: {
        Statements: [
          {
            ByteMatchStatement: {
              FieldToMatch: { Method: {} },
              PositionalConstraint: 'EXACTLY',
              SearchString: 'POST',
              TextTransformations: [{ Priority: 0, Type: 'NONE' }],
            },
          },
          {
            RegexPatternSetReferenceStatement: {
              Arn: { 'Fn::GetAtt': [regexId, 'Arn'] },
              FieldToMatch: { UriPath: {} },
              TextTransformations: [
                { Priority: 0, Type: 'URL_DECODE' },
                { Priority: 1, Type: 'NORMALIZE_PATH' },
                { Priority: 2, Type: 'LOWERCASE' },
              ],
            },
          },
          notAnthropic(),
        ],
      },
    })
    const set = one('AWS::WAFv2::RegexPatternSet').props
    expect(set.Scope).toBe('REGIONAL')
    expect(set.RegularExpressionList).toEqual(APPS.flatMap((a) => a.expensivePaths))
    expect(set.RegularExpressionList).toHaveLength(9)
  })

  it('gives Anthropic its own higher limit', () => {
    const r = rules()[2]
    expect(r.Priority).toBe(2)
    expect(r.Statement.RateBasedStatement.Limit).toBe(3000)
    expect(r.Statement.RateBasedStatement.ScopeDownStatement).toEqual({
      IPSetReferenceStatement: { Arn: { 'Fn::GetAtt': [one('AWS::WAFv2::IPSet').id, 'Arn'] } },
    })
  })

  it('protects the load balancer', () => {
    const assoc = one('AWS::WAFv2::WebACLAssociation').props
    const albId = Object.keys(t.findResources('AWS::ElasticLoadBalancingV2::LoadBalancer'))[0]
    expect(assoc.ResourceArn).toEqual({ Ref: albId })
    expect(assoc.WebACLArn).toEqual({ 'Fn::GetAtt': [one('AWS::WAFv2::WebACL').id, 'Arn'] })
  })

  it('never counts the audit status check as expensive', () => {
    const [, expensive] = rules()
    const [method, uri] = expensive.Statement.RateBasedStatement.ScopeDownStatement.AndStatement.Statements
    // The method match is the only thing that can exclude a GET.
    expect(method.ByteMatchStatement.SearchString).toBe('POST')
    expect(method.ByteMatchStatement.PositionalConstraint).toBe('EXACTLY')
    expect(uri.RegexPatternSetReferenceStatement.FieldToMatch).toEqual({ UriPath: {} })
    const patterns: string[] = one('AWS::WAFv2::RegexPatternSet').props.RegularExpressionList
    expect(patterns).toContain('^/api/audit/')
    expect(new RegExp('^/api/audit/').test('/api/audit/ghs')).toBe(true)
    // The status path is a path match for the audit prefix, so GET exclusion rests on the method alone.
    expect(new RegExp('^/api/audit/').test('/api/audit/status')).toBe(true)
    expect(method.ByteMatchStatement.SearchString).not.toBe('GET')
  })

  it('uses only the apps\' own patterns, each at most 200 characters', () => {
    const patterns: string[] = one('AWS::WAFv2::RegexPatternSet').props.RegularExpressionList
    const allowed = new Set(APPS.flatMap((a) => a.expensivePaths))
    for (const p of patterns) {
      expect(allowed.has(p)).toBe(true)
      expect(p.length).toBeLessThanOrEqual(200)
    }
  })

  it('matches paths after the WAF lowercases and strips them, with or without a trailing slash', () => {
    const patterns: string[] = one('AWS::WAFv2::RegexPatternSet').props.RegularExpressionList
    // Simulates URL_DECODE, NORMALIZE_PATH, then LOWERCASE closely enough for these paths.
    const normalize = (p: string) => decodeURIComponent(p).replace(/\/{2,}/g, '/').toLowerCase()
    const matches = (p: string) => patterns.some((r) => new RegExp(r).test(normalize(p)))
    expect(matches('/MCP')).toBe(true)
    expect(matches('/mcp')).toBe(true)
    expect(matches('/mcp/')).toBe(true)
    expect(matches('/api/v1/sandboxes/')).toBe(true)
    expect(matches('/api/v1/sandboxes')).toBe(true)
    expect(matches('/%6Dcp')).toBe(true)
    expect(matches('/mcp/extra')).toBe(false)
    for (const p of patterns) expect(p).toBe(p.toLowerCase())
  })

  it('still excludes GET /api/audit/status through the POST method match', () => {
    const [, expensive] = rules()
    const [method, uri] = expensive.Statement.RateBasedStatement.ScopeDownStatement.AndStatement.Statements
    const patterns: string[] = one('AWS::WAFv2::RegexPatternSet').props.RegularExpressionList
    const request = { method: 'GET', path: '/api/audit/status' }
    const methodMatches = request.method === method.ByteMatchStatement.SearchString
    const pathMatches = patterns.some((r) => new RegExp(r).test(request.path))
    expect(pathMatches).toBe(true)
    expect(methodMatches).toBe(false)
    expect(uri.RegexPatternSetReferenceStatement).toBeDefined()
  })
})
