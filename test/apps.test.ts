import { describe, expect, it } from 'vitest'
import { APPS } from '../lib/apps'
import { CONFIG } from '../lib/config'

describe('apps', () => {
  it('lists the four apps with unique slugs, hosts, and listener priorities', () => {
    expect(APPS).toHaveLength(4)
    expect(APPS.map((a) => a.slug)).toEqual(['opendoor', 'packwright', 'resumeiq', 'folio'])
    for (const a of APPS) expect(a.host).toBe(`${a.slug}.jameslittlefield.net`)
    expect(new Set(APPS.map((a) => a.listenerPriority)).size).toBe(APPS.length)
  })

  it('gives every app a positive integer repoId, unique across apps', () => {
    for (const a of APPS) {
      expect(Number.isInteger(a.repoId)).toBe(true)
      expect(a.repoId).toBeGreaterThan(0)
    }
    expect(new Set(APPS.map((a) => a.repoId)).size).toBe(APPS.length)
    expect(Number.isInteger(CONFIG.githubOwnerId)).toBe(true)
    expect(CONFIG.githubOwnerId).toBeGreaterThan(0)
  })

  it('is live only for apps that have passed their go-live checks', () => {
    expect(APPS.filter((a) => a.live).map((a) => a.slug)).toEqual(['opendoor', 'packwright', 'resumeiq', 'folio'])
  })

  it('every expensive path is a valid anchored regex of at most 200 characters, and there are at most 10 in all', () => {
    const all = APPS.flatMap((a) => a.expensivePaths)
    for (const p of all) {
      expect(() => new RegExp(p)).not.toThrow()
      expect(p.startsWith('^')).toBe(true)
      expect(p.length).toBeLessThanOrEqual(200)
    }
    expect(all.length).toBeLessThanOrEqual(10)
  })

  it('keeps Anthropic out of no rule by accident', () => {
    expect(CONFIG.anthropicRanges).toEqual(['160.79.104.0/21', '153.61.208.0/20'])
  })

  it('has every account fact filled in', () => {
    expect(CONFIG.hostedZoneId).toMatch(/^Z[A-Z0-9]+$/)
    expect(CONFIG.amiId).toMatch(/^ami-[0-9a-f]{17}$/)
    expect(CONFIG.portfolioDistributionId).toMatch(/^E[A-Z0-9]+$/)
    expect(CONFIG.anomalyMonitorArn.startsWith('arn:aws:ce::')).toBe(true)
    expect(CONFIG.anomalyMonitorArn).toContain(':anomalymonitor/')
  })
})
