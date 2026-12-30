const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { silentDeathAction, conflictDelay, memoryAction, hostSleepAction, sendFailureAction } = require('../src/lib/stability')
const { createChatQueue, withTimeout } = require('../src/lib/reliability')
const { createSingleFlight } = require('../src/lib/connection-guard')
const { installMemoryGuard } = require('../src/lib/memory-guard')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')

test('zombie: presence events cannot mask message silence', () => {
  // Events arrived 1 minute ago, but no real message for 31 minutes.
  assert.equal(silentDeathAction({
    linked: true, online: true, silenceMs: 60000, inboundSilenceMs: 60000,
    messageSilenceMs: 31 * 60000, messageReconnectAfterMs: 30 * 60000
  }), 'reconnect-message-silence')
})

test('440 conflict backs off to a 5 minute pause instead of fighting the other copy', () => {
  assert.ok(conflictDelay(1) < conflictDelay(2))
  assert.equal(conflictDelay(4), 300000)
  assert.equal(conflictDelay(99), 300000)
})

test('hung send times out and repeated send failures force reconnect', async () => {
  await assert.rejects(withTimeout(new Promise(() => {}), 20, 'WhatsApp send'), /timed out/)
  assert.equal(sendFailureAction({ consecutiveFailures: 5 }), 'force-reconnect')
})

test('hung handlers are bounded globally, not just per chat', async () => {
  const dropped = []
  const queue = createChatQueue({ timeoutMs: 15, maxTotalPending: 3, onDrop: (k) => dropped.push(k) })
  for (let i = 0; i < 6; i += 1) queue.run(`chat${i}`, () => new Promise(() => {}))
  assert.equal(dropped.length, 3)
  await sleep(40)
  assert.equal(queue.stats.timedOutRunning, 3)
})

test('a hung connect attempt does not latch single-flight forever', async () => {
  let calls = 0
  const flight = createSingleFlight(async () => {
    calls += 1
    if (calls === 1) return new Promise(() => {})
    return 'connected'
  }, { timeoutMs: 20 })
  await assert.rejects(flight(), /timed out/)
  assert.equal(await flight(), 'connected')
  assert.equal(calls, 2)
})

test('memory guard needs sustained pressure, brief spikes are ignored', () => {
  assert.equal(memoryAction({ rssMb: 2000, limitMb: 1024, consecutiveOver: 1 }), 'warn')
  assert.equal(memoryAction({ rssMb: 2000, limitMb: 1024, consecutiveOver: 12 }), 'restart-process')
  assert.equal(memoryAction({ rssMb: 500, limitMb: 1024, consecutiveOver: 99 }), 'ok')
  assert.equal(memoryAction({ rssMb: 9999, limitMb: 0, consecutiveOver: 99 }), 'ok')
})

test('memory guard exits only after sustained over-limit checks', async () => {
  let exits = 0
  const stop = installMemoryGuard({ limitMb: 100, intervalMs: 5, checksNeeded: 3, rssMb: () => 500, log: () => {}, exit: () => { exits += 1 } })
  await sleep(60)
  stop()
  assert.ok(exits >= 1)
})

test('host sleep/freeze is detected from the watchdog tick gap', () => {
  assert.equal(hostSleepAction({ tickGapMs: 15000, linked: true }), 'ok')
  assert.equal(hostSleepAction({ tickGapMs: 10 * 60000, linked: true }), 'force-reconnect')
  assert.equal(hostSleepAction({ tickGapMs: 10 * 60000, linked: false }), 'ok')
})

test('index wires memory, host-sleep, queue bound and connect timeout protections', () => {
  const index = src('src/index.js')
  assert.match(index, /MEMORY_RESTART_MB/)
  assert.match(index, /\[MEMORY\]/)
  assert.match(index, /hostSleepAction/)
  assert.match(index, /CHAT_QUEUE_MAX_TOTAL/)
  assert.match(index, /CONNECT_ATTEMPT_TIMEOUT_MS/)
  assert.match(index, /Saving WhatsApp credentials failed/)
  assert.match(src('src/telegram-manager.js'), /installMemoryGuard/)
  assert.match(src('src/manager.js'), /installMemoryGuard/)
})
