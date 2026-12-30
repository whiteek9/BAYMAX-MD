'use strict'

// Guards against the duplicate-socket race: connectToWhatsApp() is async
// (auth load + version fetch), and the watchdog, close handler, session
// recovery and web reset can all call it around the same moment. Two live
// sockets on one login knock each other off (440 conflict) and messages can
// land on the socket that lost, so the bot looks linked but never answers.

/**
 * Runs `fn` at most once at a time; concurrent callers share the promise.
 * With `timeoutMs`, a hung attempt stops latching the flight forever: callers
 * get a timeout error and the next caller may start a fresh attempt. The hung
 * attempt may still finish later; callers must generation-guard its effects
 * (connectToWhatsAppOnce does, disposing a socket from a stale generation).
 */
function createSingleFlight(fn, { timeoutMs = 0 } = {}) {
  let inFlight = null
  return function singleFlight(...args) {
    if (inFlight) return inFlight
    const attempt = Promise.resolve().then(() => fn(...args))
    let flight = attempt
    if (timeoutMs > 0) {
      let timer
      flight = Promise.race([
        attempt.finally(() => clearTimeout(timer)),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`Single-flight attempt timed out after ${timeoutMs}ms`)), timeoutMs); timer.unref?.() })
      ])
    }
    const mine = flight.finally(() => { if (inFlight === mine) inFlight = null })
    inFlight = mine
    return inFlight
  }
}

/** Fully retire a replaced socket: no listeners, no timers, no ws. */
function disposeSocket(sock) {
  if (!sock) return
  try { sock.ev?.removeAllListeners?.() } catch {}
  try { sock.ws?.close?.() } catch {}
  try { sock.end?.(undefined) } catch {}
}

module.exports = { createSingleFlight, disposeSocket }
