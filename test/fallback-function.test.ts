import { readFileSync } from 'node:fs'
import { existsSync } from 'node:fs'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'
import { APPS } from '../lib/apps'

const root = new URL('..', import.meta.url).pathname
const source = readFileSync(`${root}fallback/function.js`, 'utf8')

type Req = { uri: string; headers: Record<string, { value: string }> }
type Res = {
  statusCode: number
  statusDescription: string
  headers: Record<string, { value: string }>
  body: { encoding: string; data: string }
}

function run(host: string | undefined, uri: string): Req {
  const ctx = vm.createContext({})
  vm.runInContext(source, ctx)
  const headers: Req['headers'] = host === undefined ? {} : { host: { value: host } }
  const result = vm.runInContext('handler(event)', Object.assign(ctx, { event: { request: { uri, headers } } }))
  return result as Req
}

function runRaw(host: string | undefined, uri: string): Res {
  return run(host, uri) as unknown as Res
}

describe('fallback function', () => {
  it('serves each app its own page for every path', () => {
    expect(run('opendoor.jameslittlefield.net', '/apiary').uri).toBe('/opendoor.html')
    expect(run('opendoor.jameslittlefield.net', '/').uri).toBe('/opendoor.html')
  })

  it('answers 503 problem JSON on API paths, naming the app', () => {
    const res = runRaw('opendoor.jameslittlefield.net', '/api/v1/me')
    expect(res.statusCode).toBe(503)
    expect(res.statusDescription).toBe('Service Unavailable')
    expect(res.headers['content-type'].value).toBe('application/problem+json')
    expect(res.headers['cache-control'].value).toBe('no-store')
    expect(res.headers['retry-after'].value).toBe('120')
    expect(res.body.encoding).toBe('text')
    const body = JSON.parse(res.body.data)
    expect(body).toEqual({
      type: 'about:blank',
      title: 'Service Unavailable',
      status: 503,
      detail: 'Open Door is taking a short break. Try again in a few minutes.',
    })
  })

  it('answers 503 on the exact /api path', () => {
    expect(runRaw('opendoor.jameslittlefield.net', '/api').statusCode).toBe(503)
  })

  it('uses a generic name for an unknown host on API paths', () => {
    const res = runRaw('evil.example', '/api/x')
    expect(res.statusCode).toBe(503)
    expect(JSON.parse(res.body.data).detail).toBe('This app is taking a short break. Try again in a few minutes.')
  })

  it('still serves the page for / and non-API lookalikes', () => {
    expect(run('opendoor.jameslittlefield.net', '/').uri).toBe('/opendoor.html')
    expect(run('opendoor.jameslittlefield.net', '/apiary').uri).toBe('/opendoor.html')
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

  it('has a display name for exactly the slugs in APPS', () => {
    const expected: Record<string, string> = {
      opendoor: 'Open Door',
      packwright: 'Packwright',
      resumeiq: 'Resume IQ',
      folio: 'Folio',
    }
    expect(Object.keys(expected).sort()).toEqual(APPS.map((a) => a.slug).sort())
    for (const app of APPS) {
      const res = runRaw(app.host, '/api/x')
      expect(JSON.parse(res.body.data).detail).toBe(`${expected[app.slug]} is taking a short break. Try again in a few minutes.`)
    }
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
