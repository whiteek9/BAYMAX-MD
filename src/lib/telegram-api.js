'use strict'

// Minimal Telegram Bot API client (no extra packages). Uses long polling, so no webhook or public URL is needed.
const { classifyTelegramError, describeError } = require('./telegram-polling')

const TOKEN = String(process.env.TELEGRAM_BOT_TOKEN || '').trim()
// Hosts that block api.telegram.org can point this at a Bot API proxy/mirror,
// e.g. TELEGRAM_API_BASE=https://tg-proxy.example.com
const API_BASE = String(process.env.TELEGRAM_API_BASE || 'https://api.telegram.org').trim().replace(/\/+$/, '')
const BASE = `${API_BASE}/bot${TOKEN}`
const FILE_BASE = `${API_BASE}/file/bot${TOKEN}`

// Many panels have broken IPv6: DNS returns an AAAA record first and fetch
// hangs/fails. Prefer IPv4 results where Node supports it.
try { require('node:dns').setDefaultResultOrder('ipv4first') } catch {}

// Keep-alive dispatcher (and optional proxy) via undici when available.
// undici ships with Node's fetch stack / Baileys deps; if it cannot be loaded
// we simply fall back to plain global fetch.
let fetchImpl = globalThis.fetch
let dispatcher
try {
  const undici = require('undici')
  const proxy = String(process.env.TELEGRAM_PROXY_URL || '').trim()
  dispatcher = proxy
    ? new undici.ProxyAgent(proxy)
    : new undici.Agent({
        keepAliveTimeout: 30000,
        keepAliveMaxTimeout: 60000,
        connections: 4,
        connect: { timeout: 15000, family: 4 }
      })
  if (typeof undici.fetch === 'function') fetchImpl = undici.fetch
} catch { dispatcher = undefined }

function enabled() { return /^\d+:[\w-]{20,}$/.test(TOKEN) }
function apiBase() { return API_BASE }

async function rawFetch(url, init = {}, timeoutMs = 30000) {
  try {
    return await fetchImpl(url, {
      ...init,
      ...(dispatcher ? { dispatcher } : {}),
      signal: AbortSignal.timeout(timeoutMs)
    })
  } catch (error) {
    // Preserve the real cause instead of a bare "fetch failed".
    const info = classifyTelegramError(error)
    const err = new Error(`Telegram request failed (${info.kind}): ${describeError(error)}`, { cause: error })
    err.code = info.code
    err.kind = info.kind
    throw err
  }
}

function apiError(method, body, status) {
  const err = new Error(`Telegram ${method} failed: ${body.description || status}`)
  err.status = Number(body.error_code || status) || status
  err.description = body.description || ''
  err.retryAfter = body.parameters?.retry_after
  err.kind = classifyTelegramError(err).kind
  return err
}

async function call(method, params = {}, timeoutMs = 30000) {
  const r = await rawFetch(`${BASE}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(params)
  }, timeoutMs)
  const body = await r.json().catch(() => ({}))
  if (!body.ok) throw apiError(method, body, r.status)
  return body.result
}

/** Sends a file (Buffer) as a document. */
async function sendDocument(chatId, filename, buffer, caption = '') {
  const form = new FormData()
  form.append('chat_id', String(chatId))
  if (caption) form.append('caption', caption.slice(0, 1000))
  form.append('disable_notification', 'true')
  form.append('document', new Blob([buffer]), filename)
  const r = await rawFetch(`${BASE}/sendDocument`, { method: 'POST', body: form }, 60000)
  const body = await r.json().catch(() => ({}))
  if (!body.ok) throw apiError('sendDocument', body, r.status)
  return body.result
}

/** Sends a multipart request (for photos and other uploads). files: { field: { name, buffer } } */
async function callForm(method, fields = {}, files = {}) {
  const form = new FormData()
  for (const [k, v] of Object.entries(fields)) form.append(k, typeof v === 'string' ? v : JSON.stringify(v))
  for (const [k, f] of Object.entries(files)) form.append(k, new Blob([f.buffer]), f.name)
  const r = await rawFetch(`${BASE}/${method}`, { method: 'POST', body: form }, 60000)
  const body = await r.json().catch(() => ({}))
  if (!body.ok) throw apiError(method, body, r.status)
  return body.result
}

async function downloadFile(fileId) {
  const f = await call('getFile', { file_id: fileId })
  const r = await rawFetch(`${FILE_BASE}/${f.file_path}`, {}, 60000)
  if (!r.ok) throw new Error(`Telegram file download failed: ${r.status}`)
  return Buffer.from(await r.arrayBuffer())
}

// Startup connectivity probe: one clear log line instead of mystery spam.
async function checkConnectivity(timeoutMs = 15000) {
  const started = Date.now()
  try {
    const me = await call('getMe', {}, timeoutMs)
    return { ok: true, me, ms: Date.now() - started, base: API_BASE }
  } catch (error) {
    return { ok: false, error, info: classifyTelegramError(error), ms: Date.now() - started, base: API_BASE }
  }
}

function escapeHtml(s) { return String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])) }

module.exports = { enabled, call, callForm, sendDocument, downloadFile, escapeHtml, apiBase, checkConnectivity, classifyTelegramError }
