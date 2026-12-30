'use strict'
const { memoryAction } = require('./stability')

// Sustained RSS over the limit restarts this process cleanly (the supervisor
// in start.js replaces it and sessions restore) instead of letting the host
// OOM-killer take the manager and every session down at once. Brief spikes
// from media/archive work do not count: the limit must hold for ~3 minutes.
function installMemoryGuard({ label = 'bot', limitMb = Number(process.env.MANAGER_MEMORY_RESTART_MB ?? 1536), intervalMs = 15000, checksNeeded = 12, log = console.warn, exit = (code) => process.exit(code), rssMb = () => Math.round(process.memoryUsage().rss / 1048576) } = {}) {
  if (!limitMb || limitMb <= 0) return () => {}
  let over = 0
  const timer = setInterval(() => {
    const rss = rssMb()
    over = rss >= limitMb ? over + 1 : 0
    const action = memoryAction({ rssMb: rss, limitMb, consecutiveOver: over, checksNeeded })
    if (action === 'warn' && over === 1) log(`[MEMORY] ${label} RSS ${rss}MB over ${limitMb}MB guard; restarting if it stays there.`)
    if (action === 'restart-process') {
      log(`[MEMORY] ${label} RSS stayed at ${rss}MB (limit ${limitMb}MB); restarting cleanly with saved sessions.`)
      exit(1)
    }
  }, intervalMs)
  timer.unref?.()
  return () => clearInterval(timer)
}

module.exports = { installMemoryGuard }
