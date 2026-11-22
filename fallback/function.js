// CloudFront Functions (JS 2.0) viewer-request handler for the fallback site.
// CloudFront Functions cannot import, so this list is kept in step with
// lib/apps.ts by test/fallback-function.test.ts.
var SLUGS = ['opendoor', 'packwright', 'resumeiq', 'folio']

function handler(event) {
  var request = event.request
  if (request.uri.indexOf('/assets/') === 0) {
    return request
  }
  var hostHeader = request.headers && request.headers.host
  var host = hostHeader && hostHeader.value ? String(hostHeader.value).toLowerCase() : ''
  var label = host.split('.')[0]
  request.uri = SLUGS.indexOf(label) !== -1 ? '/' + label + '.html' : '/index.html'
  return request
}
