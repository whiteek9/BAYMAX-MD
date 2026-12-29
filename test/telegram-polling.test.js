'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const { classifyTelegramError, describeError, pollBackoffMs, createPollErrorLogger } = require('../src/lib/telegram-polling')

function fetchFailed(code, message) {
  const cause = new Error(message || code)
  cause.code = code
  return new Error('fetch failed', { cause })
}

test('fetch failed is classified by its real cause', () => {
  assert.equal(classifyTelegramError(fetchFailed('ENOTFOUND', 'getaddrinfo ENOTFOUND api.telegram.org')).kind, 'dns')
  assert.equal(classifyTelegramError(fetchFailed('ECONNRESET')).kind, 'reset')
  assert.equal(classifyTelegramError(fetchFailed('ETIMEDOUT')).kind, 'timeout')
  assert.equal(classifyTelegramError(fetchFailed('UND_ERR_CONNECT_TIMEOUT')).kind, 'timeout')
  assert.equal(classifyTelegramError(fetchFailed('UNABLE_TO_VERIFY_LEAF_SIGNATURE')).kind, 'tls')
  assert.match(describeError(fetchFailed('ENOTFOUND', 'getaddrinfo ENOTFOUND api.telegram.org')), /ENOTFOUND/)
  assert.match(classifyTelegramError(fetchFailed('ENOTFOUND')).hint, /DNS|TELEGRAM_API_BASE/)
})

test('409 conflict and 401 token errors get clear guidance', () => {
  const conflict = new Error('Telegram getUpdates failed: Conflict: terminated by other getUpdates request')
  conflict.status = 409
  const info = classifyTelegramError(conflict)
  assert.equal(info.kind, 'conflict')
  assert.match(info.hint, /only ONE instance|Stop the other copy/)

  const unauthorized = new Error('Telegram getUpdates failed: Unauthorized')
  unauthorized.status = 401
  assert.equal(classifyTelegramError(unauthorized).kind, 'unauthorized')
  assert.match(classifyTelegramError(unauthorized).hint, /TELEGRAM_BOT_TOKEN|BotFather/)
})

test('backoff grows, caps at ~60s, honours retry_after', () => {
  const noJitter = () => 0.5
  assert.equal(pollBackoffMs(1, {}, noJitter), 2000)
  assert.equal(pollBackoffMs(2, {}, noJitter), 4000)
  assert.equal(pollBackoffMs(3, {}, noJitter), 8000)
  assert.ok(pollBackoffMs(20, {}, noJitter) <= 60000)
  assert.equal(pollBackoffMs(1, { retryAfter: 30 }, noJitter), 30500)
  assert.ok(pollBackoffMs(1, { kind: 'conflict' }, noJitter) >= 15000)
  assert.ok(pollBackoffMs(1, { kind: 'unauthorized' }, noJitter) >= 60000)
  // jitter stays within ±25%
  assert.ok(pollBackoffMs(3, {}, () => 1) <= 10000)
  assert.ok(pollBackoffMs(3, {}, () => 0) >= 6000)
})

test('poll error log throttles spam and reports recovery', () => {
  const lines = []
  let now = 1000000
  const logger = createPollErrorLogger({ log: (l) => lines.push(l), now: () => now })
  const err = fetchFailed('ENOTFOUND', 'getaddrinfo ENOTFOUND api.telegram.org')

  logger.failure(err, 2000)
  const firstCount = lines.length
  assert.ok(firstCount >= 2)
  assert.match(lines.join('\n'), /dns/)
  assert.match(lines.join('\n'), /WhatsApp sessions keep running/)

  // Repeated failures inside a minute: no new lines.
  for (let i = 0; i < 10; i++) { now += 5000; logger.failure(err, 60000) }
  assert.equal(lines.length, firstCount)

  // After a minute: one summary line.
  now += 30000
  logger.failure(err, 60000)
  assert.equal(lines.length, firstCount + 1)
  assert.match(lines.at(-1), /still failing/)

  assert.equal(logger.success(), true)
  assert.match(lines.at(-1), /polling recovered/)
  assert.equal(logger.success(), false)
})

test('manager uses 25s long-poll, backoff logger and connectivity probe', () => {
  const manager = fs.readFileSync(path.join(__dirname, '..', 'src', 'telegram-manager.js'), 'utf8')
  assert.match(manager, /timeout: 25/)
  assert.doesNotMatch(manager, /timeout: 50/)
  assert.match(manager, /createPollErrorLogger/)
  assert.match(manager, /pollBackoffMs\(failures/)
  assert.match(manager, /checkConnectivity/)
  assert.doesNotMatch(manager, /polling error:', error\.message/)
})

test('telegram api supports base/proxy env and ipv4-first DNS', () => {
  const api = fs.readFileSync(path.join(__dirname, '..', 'src', 'lib', 'telegram-api.js'), 'utf8')
  assert.match(api, /TELEGRAM_API_BASE/)
  assert.match(api, /TELEGRAM_PROXY_URL/)
  assert.match(api, /ipv4first/)
  assert.match(api, /keepAliveTimeout/)
  const env = fs.readFileSync(path.join(__dirname, '..', '.env.example'), 'utf8')
  assert.match(env, /TELEGRAM_API_BASE/)
  assert.match(env, /TELEGRAM_PROXY_URL/)
})
