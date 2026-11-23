import { readFileSync } from 'node:fs'
import { existsSync } from 'node:fs'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'
import { APPS } from '../lib/apps'

const root = new URL('..', import.meta.url).pathname
const source = readFileSync(`${root}fallback/function.js`, 'utf8')

type Req = { uri: string; headers: Record<string, { value: string }> }

function run(host: string | undefined, uri: string): Req {
  const ctx = vm.createContext({})
  vm.runInContext(source, ctx)
  const headers: Req['headers'] = host === undefined ? {} : { host: { value: host } }
  const result = vm.runInContext('handler(event)', Object.assign(ctx, { event: { request: { uri, headers } } }))
  return result as Req
}

describe('fallback function', () => {
  it('serves each app its own page for every path', () => {
    expect(run('opendoor.jameslittlefield.net', '/api/v1/anything').uri).toBe('/opendoor.html')
    expect(run('opendoor.jameslittlefield.net', '/').uri).toBe('/opendoor.html')
  })

  it('passes assets through untouched', () => {
    expect(run('opendoor.jameslittlefield.net', '/assets/x.mp4').uri).toBe('/assets/x.mp4')
  })

  it('sends an unknown host to the index page', () => {
    expect(run('evil.example', '/anything').uri).toBe('/index.html')
  })

  it('ignores the case of the host', () => {
    expect(run('PackWright.JamesLittlefield.net', '/x').uri).toBe('/packwright.html')
  })

  it('handles a missing host header', () => {
    expect(run(undefined, '/x').uri).toBe('/index.html')
  })

  it('knows exactly the slugs in APPS', () => {
    for (const app of APPS) {
      expect(run(app.host, '/').uri).toBe(`/${app.slug}.html`)
    }
    expect(run('notanapp.jameslittlefield.net', '/').uri).toBe('/index.html')
  })

  it('keeps its slug list equal to APPS', () => {
    const m = source.match(/SLUGS\s*=\s*\[([^\]]*)\]/)
    expect(m).not.toBeNull()
    const slugs = [...(m as RegExpMatchArray)[1].matchAll(/'([^']+)'/g)].map((x) => x[1])
    expect(slugs.sort()).toEqual(APPS.map((a) => a.slug).sort())
  })
})

describe('fallback pages', () => {
  const names = [...APPS.map((a) => a.slug), 'index']
  it.each(names)('has %s.html with no em dash', (name) => {
    const path = `${root}fallback/site/${name}.html`
    expect(existsSync(path)).toBe(true)
    const html = readFileSync(path, 'utf8')
    expect(html).not.toContain('\u2014')
    expect(html).toContain('lang="en"')
    expect(html).not.toContain('<script')
  })
})
