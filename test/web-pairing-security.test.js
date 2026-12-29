'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')

function fakeApp() {
  const routes = { get: {}, post: {} }
  return {
    routes,
    use() {},
    get(path, handler) { routes.get[path] = handler },
    post(path, handler) { routes.post[path] = handler }
  }
}
function fakeRes() {
  return {
    statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body; return this },
    setHeader() {}, sendStatus() {}, type() { return this }, send() { return this }
  }
}
const req = (remoteAddress, extra = {}) => ({ socket: { remoteAddress }, headers: {}, body: {}, query: {}, ...extra })

test('web pairing never leaks QR/phone or SESSION_ID to the public', async () => {
  delete process.env.WEB_PAIR_SECRET
  delete require.cache[require.resolve('../src/lib/web-pairing')]
  const { installWebPairing } = require('../src/lib/web-pairing')
  const app = fakeApp()
  installWebPairing(app, {
    getStatus: () => ({ botName: 'BAYMAX MD', connected: false, status: 'qr', phone: '263778817765', qr: 'SECRET-QR', plugins: 1, prefix: '.' }),
    requestPairingCode: async () => ({ ok: true, code: 'ABCD-1234', number: '263778817765' }),
    resetSession: async () => {}
  })

  // Public caller: status has no QR/phone, pair/reset/session are refused.
  let res = fakeRes()
  app.routes.get['/api/status'](req('203.0.113.9'), res)
  assert.equal(res.body.qr, undefined)
  assert.equal(res.body.phone, undefined)
  res = fakeRes()
  await app.routes.post['/api/pair'](req('203.0.113.9', { body: { phone: '263778817765' } }), res)
  assert.equal(res.statusCode, 401)
  res = fakeRes()
  app.routes.get['/api/session-id'](req('203.0.113.9'), res)
  assert.equal(res.statusCode, 401)
  res = fakeRes()
  await app.routes.post['/api/reset-session'](req('203.0.113.9'), res)
  assert.equal(res.statusCode, 401)

  // Local manager (loopback) still pairs, with number normalisation.
  res = fakeRes()
  await app.routes.post['/api/pair'](req('127.0.0.1', { body: { phone: '+263 77 881 7765' } }), res)
  assert.equal(res.body.ok, true)
  assert.equal(res.body.code, 'ABCD-1234')
})
