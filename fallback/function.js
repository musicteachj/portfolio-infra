// CloudFront Functions (JS 2.0) viewer-request handler for the fallback site.
// CloudFront Functions cannot import, so SLUGS is kept in step with lib/apps.ts by
// test/fallback-function.test.ts, which also checks that NAMES covers exactly those slugs.
var SLUGS = ['opendoor', 'packwright', 'resumeiq', 'folio']
var NAMES = { opendoor: 'Open Door', packwright: 'Packwright', resumeiq: 'Resume IQ', folio: 'Folio' }

function handler(event) {
  var request = event.request
  var hostHeader = request.headers && request.headers.host
  var host = hostHeader && hostHeader.value ? String(hostHeader.value).toLowerCase() : ''
  var label = host.split('.')[0]
  var known = SLUGS.indexOf(label) !== -1

  // API calls get a machine-readable 503 (RFC 9457 problem JSON) instead of the HTML page, so a
  // client that is still connected sees a clear "unavailable" rather than a 200 it cannot parse.
  if (request.uri === '/api' || request.uri.indexOf('/api/') === 0) {
    var name = known ? NAMES[label] : 'This app'
    return {
      statusCode: 503,
      statusDescription: 'Service Unavailable',
      headers: {
        'content-type': { value: 'application/problem+json' },
        'cache-control': { value: 'no-store' },
        'retry-after': { value: '120' },
      },
      body: {
        encoding: 'text',
        data: JSON.stringify({
          type: 'about:blank',
          title: 'Service Unavailable',
          status: 503,
          detail: name + ' is taking a short break. Try again in a few minutes.',
        }),
      },
    }
  }

  if (request.uri.indexOf('/assets/') === 0) {
    return request
  }
  request.uri = known ? '/' + label + '.html' : '/index.html'
  return request
}
