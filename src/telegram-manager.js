'use strict'

// BOT_MODE=telegram
// People pair their WhatsApp number by chatting to your Telegram bot (/pair 2547...).
// Each paired number runs as its own BAYMAX MD bot. Admins manually save all logins
// as one compressed Telegram document, referenced by a pinned index for redeploy restores.
require('dotenv').config()
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { spawn } = require('node:child_process')
const { watchChild } = require('./lib/child-recovery')
const { readLocalIndex, writeLocalIndex } = require('./lib/local-index')
const express = require('express')
const tg = require('./lib/telegram-api')
const { pack, unpack } = require('./lib/session-backup')
const { decodeSessions, encodeSessions } = require('./lib/telegram-session-archive')
const { cleanNumber, numberProblem } = require('./lib/pairing')
const { resolvePublicPort } = require('./lib/hosting')
const { sessionCapacity, staggerDelayMs, childRestartDelayMs } = require('./lib/session-capacity')
const appearance = require('./lib/telegram-appearance')
const { createPollErrorLogger, pollBackoffMs, classifyTelegramError } = require('./lib/telegram-polling')
const { installMemoryGuard } = require('./lib/memory-guard')
installMemoryGuard({ label: 'telegram manager' })

if (!tg.enabled()) {
  console.error('[telegram] TELEGRAM_BOT_TOKEN is missing or invalid. Get it from @BotFather and set it in the Startup tab / .env.')
  process.exit(1)
}

const ADMIN_IDS = String(process.env.TELEGRAM_ADMIN_IDS || process.env.TELEGRAM_ADMIN_ID || '')
  .split(/[\s,]+/).map((s) => s.trim()).filter(Boolean)
if (!ADMIN_IDS.length) console.warn('[telegram] TELEGRAM_ADMIN_IDS is empty: nobody has admin commands. Message @userinfobot to get your id.')
const STORAGE_CHAT = String(process.env.TELEGRAM_STORAGE_CHAT_ID || ADMIN_IDS[0] || '').trim()
const PORT = resolvePublicPort()
const HOST = process.env.HOST || '0.0.0.0'
const ROOT = path.resolve(__dirname, '..')
const BASE_DATA = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'))
const SESSIONS_DIR = path.join(BASE_DATA, 'sessions')
// As many bots as the server's memory allows unless MAX_SESSIONS is set.
// Uses the container limit when present (Pterodactyl RAM is not host RAM)
// and budgets ~200 MB per session plus a manager/OS reserve.
const CAPACITY = sessionCapacity()
const MAX_SESSIONS = CAPACITY.maxSessions
console.log(`[telegram] session capacity: ${MAX_SESSIONS} bot(s) (${CAPACITY.limitMb} MB ${CAPACITY.containerLimited ? 'container' : 'host'} RAM, ${CAPACITY.perSessionMb} MB/session, ${CAPACITY.reserveMb} MB reserve${CAPACITY.explicit ? ', MAX_SESSIONS set explicitly' : ''})`)
const SESSION_START_INTERVAL_MS = Number(process.env.SESSION_START_INTERVAL_MS ?? 2000)
const MAX_CONCURRENT_PAIRINGS = Math.max(1, Number(process.env.MAX_CONCURRENT_PAIRINGS || 3))
const BASE_CHILD_PORT = Number(process.env.SESSION_BASE_PORT || 4100)
const SESSION_CHECK_INTERVAL = Number(process.env.TELEGRAM_SESSION_CHECK_INTERVAL_MS || process.env.TELEGRAM_BACKUP_INTERVAL_MS || 5 * 60 * 1000)
const BOT_NAME = process.env.BOT_NAME || 'BAYMAX MD'
let shuttingDown = false

fs.mkdirSync(SESSIONS_DIR, { recursive: true })

// Main admins come from the console / config; extra admins are added from Telegram with /addadmin.
const isMainAdmin = (id) => ADMIN_IDS.includes(String(id))
const isAdmin = (id) => isMainAdmin(id) || (db.admins || []).includes(String(id))
const allAdmins = () => [...new Set([...ADMIN_IDS, ...(db.admins || [])])]
const PROFILE_PHOTO = appearance.profilePhotoPath()
const cleanPhone = cleanNumber // +263…, 00263… and spaced numbers all normalise the same
const esc = tg.escapeHtml
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ---------- Index stored in Telegram (pinned document in the storage chat) ----------
let db = {
  version: 1,
  sessions: {},          // phone -> { owner, ownerName, fileId, msgId, hash, bundle, pairedAt }
  users: {},             // tgId -> { name, username, banned, joinedAt }
  restrictedPhones: [],  // numbers that may not be paired
  admins: [],            // extra admins added from Telegram
  settings: { maintenance: false, maxPerUser: Number(process.env.TELEGRAM_MAX_PER_USER || 1), pairingOpen: true }
}
const LOCAL_INDEX = path.join(BASE_DATA, 'telegram-index.json')
const loadedLocalIndex = readLocalIndex(LOCAL_INDEX, db)
const localIndexExists = loadedLocalIndex !== db
db = loadedLocalIndex
function saveLocalIndex() {
  try { writeLocalIndex(LOCAL_INDEX, db) } catch (error) { console.error('[telegram] local index save failed:', error.message) }
}
let indexMsgId = null
let indexTimer = null
let indexSaving = Promise.resolve()

async function loadIndex() {
  if (!STORAGE_CHAT) return
  try {
    const chat = await tg.call('getChat', { chat_id: STORAGE_CHAT })
    const pinned = chat.pinned_message
    if (pinned?.document?.file_name === 'baymax-md-index.json') {
      const buf = await tg.downloadFile(pinned.document.file_id)
      const saved = JSON.parse(buf.toString('utf8'))
      if (!localIndexExists) db = { ...db, ...saved, settings: { ...db.settings, ...(saved.settings || {}) } }
      saveLocalIndex()
      indexMsgId = pinned.message_id
      console.log(`[telegram] loaded index: ${Object.keys(db.sessions).length} session(s), ${Object.keys(db.users).length} user(s)`)
    } else console.log('[telegram] no saved index yet; starting fresh')
  } catch (error) {
    console.error('[telegram] could not read storage chat. Make sure every admin has pressed /start on the bot.', error.message)
  }
}

function saveIndexSoon() {
  saveLocalIndex()
  clearTimeout(indexTimer)
  indexTimer = setTimeout(() => { void saveIndex() }, 1500)
}

function saveIndex() {
  saveLocalIndex()
  indexSaving = indexSaving.then(async () => {
    if (!STORAGE_CHAT) return false
    try {
      const msg = await tg.sendDocument(STORAGE_CHAT, 'baymax-md-index.json', Buffer.from(JSON.stringify(db, null, 1)),
        `🗂 ${BOT_NAME} index · ${Object.keys(db.sessions).length} session(s). Keep this pinned, do not delete.`)
      await tg.call('pinChatMessage', { chat_id: STORAGE_CHAT, message_id: msg.message_id, disable_notification: true })
      const old = indexMsgId
      indexMsgId = msg.message_id
      if (old) await tg.call('deleteMessage', { chat_id: STORAGE_CHAT, message_id: old }).catch(() => {})
      return true
    } catch (error) {
      console.error('[telegram] index save failed:', error.message)
      return false
    }
  })
  return indexSaving
}

/** Sends one combined Telegram document only when an admin requests a backup. */
async function backupSessions() {
  if (!STORAGE_CHAT) throw new Error('Set TELEGRAM_STORAGE_CHAT_ID or TELEGRAM_ADMIN_ID to enable Telegram backups.')
  const sessions = {}
  for (const [phone, rec] of Object.entries(db.sessions)) {
    if (rec.pending) continue
    const packed = pack(path.join(SESSIONS_DIR, phone))
    if (packed) sessions[phone] = packed
  }
  const phones = Object.keys(sessions)
  if (!phones.length) return 0

  const buffer = encodeSessions(sessions)
  if (buffer.length > 49 * 1024 * 1024) {
    throw new Error('Combined backup exceeds Telegram’s 49 MB upload limit.')
  }
  const msg = await tg.sendDocument(
    STORAGE_CHAT,
    'baymax-md-sessions.backup.gz',
    buffer,
    `💾 ${BOT_NAME} backup · ${phones.length} session(s) · ${new Date().toISOString()}`
  )
  const previousMessages = new Set(phones.map((phone) => db.sessions[phone].msgId).filter(Boolean))
  for (const phone of phones) {
    Object.assign(db.sessions[phone], {
      fileId: msg.document.file_id,
      msgId: msg.message_id,
      hash: sessions[phone].hash,
      bundle: 1,
      savedAt: Date.now()
    })
  }
  if (!(await saveIndex())) throw new Error('Could not save the Telegram backup index.')
  for (const messageId of previousMessages) {
    if (messageId !== msg.message_id) await tg.call('deleteMessage', { chat_id: STORAGE_CHAT, message_id: messageId }).catch(() => {})
  }
  return phones.length
}

async function forgetSession(phone) {
  const rec = db.sessions[phone]
  delete db.sessions[phone]
  const stillReferenced = rec?.msgId && Object.values(db.sessions).some((session) => session.msgId === rec.msgId)
  if (rec?.msgId && !stillReferenced && STORAGE_CHAT) await tg.call('deleteMessage', { chat_id: STORAGE_CHAT, message_id: rec.msgId }).catch(() => {})
  saveIndexSoon()
}

async function restoreAll() {
  const archiveCache = new Map()
  const restored = []
  for (const [phone, rec] of Object.entries(db.sessions)) {
    const dir = path.join(SESSIONS_DIR, phone)
    if (fs.existsSync(path.join(dir, 'auth', 'creds.json')) || hasCreds(dir)) continue
    if (!rec.fileId) continue
    try {
      let data
      if (rec.bundle === 1) {
        if (!archiveCache.has(rec.fileId)) archiveCache.set(rec.fileId, decodeSessions(await tg.downloadFile(rec.fileId)))
        data = archiveCache.get(rec.fileId)[phone]?.data
        if (!data) continue
      } else {
        data = (await tg.downloadFile(rec.fileId)).toString('utf8')
      }
      fs.mkdirSync(dir, { recursive: true })
      unpack(data, dir)
      restored.push(phone)
      console.log(`[telegram] restored session ${phone}`)
    } catch (error) { console.error(`[telegram] restore ${phone} failed:`, error.message) }
  }
  return restored
}

function hasCreds(dir) {
  try {
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).some((e) =>
      e.isDirectory() ? walk(path.join(d, e.name)) : e.name === 'creds.json' && fs.statSync(path.join(d, e.name)).size > 0)
    return fs.existsSync(dir) && walk(dir)
  } catch { return false }
}

// ---------- Bot processes (one per WhatsApp number) ----------
const procs = new Map() // phone -> { phone, port, proc, startedAt, restarts, stopping, everConnected }

function freePort() {
  const used = new Set([...procs.values()].map((s) => s.port))
  let p = BASE_CHILD_PORT
  while (used.has(p)) p++
  return p
}

function startSession(phone) {
  const existing = procs.get(phone)
  const port = existing?.port || freePort()
  const dataDir = path.join(SESSIONS_DIR, phone)
  fs.mkdirSync(dataDir, { recursive: true })
  const env = {
    ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir, WEB_PAIRING: 'true',
    LOGIN_METHOD: '', PAIRING_NUMBER: '', WEB_PAIR_SECRET: '', SESSION_ID: '', SESSION_STORE_KEY: phone,
    WHITE_MD_CHILD: '1', DATABASE_URL: '', SESSION_DATABASE_URL: '', SESSION_BACKUP_SECRET: '', TELEGRAM_BOT_TOKEN: ''
  }
  delete env.AUTH_DIR
  delete env.SETTINGS_FILE
  const proc = spawn(process.execPath, [path.join(__dirname, 'index.js')], { cwd: ROOT, env, stdio: ['ignore', 'inherit', 'inherit'] })
  const entry = { phone, port, proc, startedAt: Date.now(), restarts: existing?.restarts || 0, stopping: false, everConnected: existing?.everConnected || false }
  procs.set(phone, entry)
  entry.cancelRecovery = watchChild(proc, {
    active: () => procs.get(phone) === entry && !entry.stopping && !shuttingDown,
    restart: () => startSession(phone),
    onFailure: () => {
      if (Date.now() - entry.startedAt > 10 * 60 * 1000) entry.restarts = 0
      entry.restarts++
      console.warn(`[telegram] bot ${phone} stopped; automatic recovery scheduled`)
    },
    delay: () => childRestartDelayMs(entry.restarts, phone)
  })
  return entry
}

// Bulk (re)starts are spaced out so a manager restart does not reconnect
// every number to WhatsApp in the same second (throttling / 440 storms).
let nextStartAt = 0
const queuedStarts = new Set()
function startSessionStaggered(phone) {
  if (procs.has(phone) || queuedStarts.has(phone) || shuttingDown) return null
  queuedStarts.add(phone)
  const now = Date.now()
  const delay = Math.max(0, nextStartAt - now)
  nextStartAt = Math.max(now, nextStartAt) + SESSION_START_INTERVAL_MS
  if (delay === 0) { queuedStarts.delete(phone); const s = startSession(phone); s.everConnected = true; return s }
  const timer = setTimeout(() => {
    queuedStarts.delete(phone)
    if (shuttingDown || procs.has(phone)) return
    const rec = db.sessions[phone]
    if (!rec || rec.pending || db.restrictedPhones.includes(phone)) return
    if (!hasCreds(path.join(SESSIONS_DIR, phone))) return
    const s = startSession(phone); s.everConnected = true
  }, delay)
  timer.unref?.()
  return null
}

async function stopSession(phone, { wipe = true } = {}) {
  const s = procs.get(phone)
  if (s) {
    s.stopping = true
    s.cancelRecovery?.()
    if (wipe) { try { await fetch(`http://127.0.0.1:${s.port}/api/reset-session`, { method: 'POST', signal: AbortSignal.timeout(5000) }) } catch {} }
    try { s.proc.kill('SIGTERM') } catch {}
    procs.delete(phone)
    setTimeout(() => { try { s.proc.kill('SIGKILL') } catch {} }, 3000)
  }
  if (wipe) setTimeout(() => fs.rmSync(path.join(SESSIONS_DIR, phone), { recursive: true, force: true }), 3500)
}

async function childJson(s, p, init) {
  const r = await fetch(`http://127.0.0.1:${s.port}${p}`, { ...init, signal: AbortSignal.timeout(8000) })
  return { status: r.status, body: await r.json().catch(() => ({})) }
}
async function childStatus(s) { try { return (await childJson(s, '/api/status')).body } catch { return {} } }

async function waitForChild(s, ms = 60000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if ((await childStatus(s)).ok) return true
    await sleep(700)
  }
  return false
}

// ---------- Telegram helpers ----------
async function send(chatId, text, extra = {}) {
  try { return await tg.call('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true, ...extra }) }
  catch (error) { console.error('[telegram] send failed:', error.message) }
}
async function notifyAdmins(text) { for (const id of allAdmins()) await send(id, text) }
const userLabel = (id) => { const u = db.users[id]; return u ? `${esc(u.name || '')}${u.username ? ' @' + esc(u.username) : ''} (<code>${id}</code>)` : `<code>${id}</code>` }
const userSessions = (id) => Object.entries(db.sessions).filter(([, r]) => String(r.owner) === String(id)).map(([p]) => p)

const pairingNow = new Set() // phones with a code being generated right now
const pendingPairings = new Map() // phone -> pairedAt token, code sent, waiting for link
const cancelledPairings = new Set() // phones deleted mid-pairing; do not resurrect them

async function handlePair(msg, phoneArg) {
  const from = msg.from, chat = msg.chat.id, uid = String(from.id)
  const phone = cleanPhone(phoneArg)
  if (!phone) return send(chat, '🩺 Send your WhatsApp number with country code.\nExample: <code>/pair 263778817765</code>')
  if (numberProblem(phone)) return send(chat, '❌ That number does not look complete. Start with the country code (not 0).\nExample: <code>/pair 263778817765</code>\nTip: +263 77 881 7765 also works.')
  if (!isAdmin(uid)) {
    if (db.settings.maintenance || !db.settings.pairingOpen) return send(chat, '🔧 Pairing is closed right now. Try again later.')
    if (db.restrictedPhones.includes(phone)) return send(chat, '⛔ This number is restricted by the admin.')
    const mine = userSessions(uid).filter((p) => p !== phone)
    // Count pairings still in flight too, so parallel /pair calls cannot
    // slip past the per-member limit before any session record exists.
    const inFlightMine = [...pendingPairings.keys()].filter((p) => p !== phone && String(db.sessions[p]?.owner) === uid)
    if (mine.length + inFlightMine.length >= db.settings.maxPerUser && !db.sessions[phone]) return send(chat, `You already have ${mine.length} paired number(s) (limit ${db.settings.maxPerUser}). Remove one with /delpair first.`)
    const rec = db.sessions[phone]
    if (rec && String(rec.owner) !== uid) return send(chat, '❌ This number is already paired by someone else.')
  }
  if (pairingNow.has(phone) || pendingPairings.has(phone)) return send(chat, '⏳ A code for this number is already active. Enter it in WhatsApp, or wait for it to expire (about 2 minutes) and send /pair again.')
  if (pairingNow.size + pendingPairings.size >= MAX_CONCURRENT_PAIRINGS) return send(chat, '⏳ Many people are pairing right now. Wait a minute and try again.')
  if (!db.sessions[phone] && Object.keys(db.sessions).length >= MAX_SESSIONS) return send(chat, `❌ The server is full (${MAX_SESSIONS} bots, its memory limit). Try later or ask the admin to upgrade RAM / raise MAX_SESSIONS.`)

  // Never destroy a working bot by re-pairing it: if this number is already
  // live, say so instead of wiping its login to make a new code.
  const running = procs.get(phone)
  if (running && db.sessions[phone] && !db.sessions[phone].pending) {
    const st = await childStatus(running)
    if (st.connected) return send(chat, `✅ <code>+${phone}</code> is already live. Send <code>${esc(st.prefix || '.')}menu</code> in WhatsApp.\nTo link it again from scratch, remove it first with /delpair ${phone}.`)
  }

  pairingNow.add(phone)
  cancelledPairings.delete(phone)
  const hadRecord = Boolean(db.sessions[phone])
  const wait = await send(chat, `⏳ Getting a pairing code for <code>+${phone}</code>…`)
  const fail = async (text) => {
    await stopSession(phone)
    // A failed first pairing must not leave a ghost session eating the
    // member's slot; a failed re-pair keeps the record so they can retry.
    if (!hadRecord && db.sessions[phone]?.pending) { delete db.sessions[phone]; saveIndexSoon() }
    if (wait) await tg.call('deleteMessage', { chat_id: chat, message_id: wait.message_id }).catch(() => {})
    return send(chat, text)
  }
  try {
    if (procs.has(phone)) { await stopSession(phone); await sleep(4000) }
    const s = startSession(phone)
    if (!(await waitForChild(s))) return fail('❌ The bot did not start in time. Wait a moment and send /pair again.')
    let code = null, error = null
    const deadline = Date.now() + 90000
    while (!code && Date.now() < deadline) {
      try {
        const r = await childJson(s, '/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone }) })
        if (r.body?.ok) code = r.body.code
        else if (r.body?.reason === 'already-registered') { error = 'This number is already linked and live. Send .menu in WhatsApp, or /delpair first to link again.'; break }
        else if (r.body?.reason === 'invalid-number') { error = 'WhatsApp rejected that number. Check the country code and try again.'; break }
        else if (r.body?.reason === 'request-failed') { error = 'WhatsApp would not issue a code (it limits new links when asked too often). Wait 5–10 minutes, make sure WhatsApp is updated and online, then /pair again.'; break }
        else if (r.body?.reason !== 'not-ready' && r.body?.reason !== 'busy') { error = r.body?.error || 'Pairing failed. Try again.'; break }
      } catch {}
      if (!code) await sleep(2500)
    }
    if (cancelledPairings.has(phone)) { await stopSession(phone); return }
    if (!code) return fail(`❌ ${esc(error || 'WhatsApp did not return a code in time. Check the number is on WhatsApp, then send /pair again.')}`)
    if (wait) await tg.call('deleteMessage', { chat_id: chat, message_id: wait.message_id }).catch(() => {})
    await send(chat, [
      `🔑 Your pairing code for <code>+${phone}</code>:`, '', `<code>${esc(code)}</code>`, '',
      '1. Open WhatsApp → Settings → Linked devices', '2. Tap <b>Link a device</b> → <b>Link with phone number instead</b>',
      '3. Enter the code above (with or without the dash).', '', '⏱ The code expires in about 2 minutes — enter it now. I will tell you when BAYMAX is live. 🩺'
    ].join('\n'))
    const pairedAt = Date.now()
    db.sessions[phone] = { ...(db.sessions[phone] || {}), owner: db.sessions[phone]?.owner || uid, ownerName: from.first_name || '', pairedAt, pending: true }
    pendingPairings.set(phone, pairedAt)
    saveIndexSoon()
    void watchConnect(phone, chat, uid, pairedAt)
  } catch (error) {
    console.error('[telegram] pair failed:', error.message)
    return fail('❌ Something went wrong while pairing. Wait a moment and send /pair again.')
  } finally { pairingNow.delete(phone) }
}

async function watchConnect(phone, chat, uid, pairedAt) {
  const end = Date.now() + 4 * 60 * 1000
  try {
    while (Date.now() < end) {
      await sleep(4000)
      if (cancelledPairings.has(phone) || pendingPairings.get(phone) !== pairedAt) return
      const s = procs.get(phone)
      if (!s) return
      const st = await childStatus(s)
      if (st.connected) {
        s.everConnected = true
        const rec = db.sessions[phone]
        if (rec && rec.pairedAt === pairedAt) { delete rec.pending; rec.owner = rec.owner || uid }
        saveIndexSoon()
        await send(chat, `✅ <b>${esc(BOT_NAME)}</b> is now live on <code>+${phone}</code>! 🩺\nSend <code>${esc(st.prefix || '.')}menu</code> in WhatsApp to see the commands.\nYour WhatsApp DM also gets the “YOUR BAYMAX IS ALIVE” message with the Get Session button.`)
        if (!isAdmin(uid)) await notifyAdmins(`🆕 New pairing: <code>+${phone}</code> by ${userLabel(uid)}`)
        return
      }
    }
    // Only expire the pairing this watcher belongs to — a newer /pair for
    // the same number must not be deleted by an older watcher timing out.
    if (db.sessions[phone]?.pending && db.sessions[phone]?.pairedAt === pairedAt) {
      delete db.sessions[phone]
      saveIndexSoon()
      await stopSession(phone)
      await send(chat, `⌛ The code for <code>+${phone}</code> expired before it was entered. Send /pair ${phone} for a fresh code, and enter it within 2 minutes.`)
    }
  } finally {
    if (pendingPairings.get(phone) === pairedAt) pendingPairings.delete(phone)
  }
}

async function removeSession(phone, { by = null, reason = '' } = {}) {
  cancelledPairings.add(phone)
  pendingPairings.delete(phone)
  const rec = db.sessions[phone]
  await stopSession(phone)
  await forgetSession(phone)
  if (rec?.owner && String(rec.owner) !== String(by)) {
    await send(rec.owner, `🗑 Your bot on <code>+${phone}</code> was removed${reason ? ': ' + esc(reason) : '.'}`)
  }
  return Boolean(rec)
}

// ---------- Commands ----------
const USER_HELP = appearance.userHelp(BOT_NAME, esc)
const ADMIN_HELP = appearance.ADMIN_HELP

async function statusLine(phone) {
  const s = procs.get(phone)
  const st = s ? await childStatus(s) : {}
  const icon = st.connected ? '🟢' : s ? '🟡' : '🔴'
  return { icon, text: st.connected ? 'online' : (st.status || (s ? 'starting' : 'stopped')) }
}

// ---------- Welcome card with buttons ----------
const awaitingNumber = new Map() // tgId -> time we asked for their number
let welcomePhotoId = null

function menuKeyboard(admin) {
  return appearance.menuKeyboard(admin, db.settings)
}

async function sendWelcome(chat, from, admin) {
  const caption = appearance.welcomeCaption({
    botName: BOT_NAME, firstName: from?.first_name || '', esc,
    sessions: Object.keys(db.sessions).length, maxSessions: MAX_SESSIONS, admin
  })
  const reply_markup = menuKeyboard(admin)
  try {
    if (welcomePhotoId) return await tg.call('sendPhoto', { chat_id: chat, photo: welcomePhotoId, caption, parse_mode: 'HTML', reply_markup })
    const image = appearance.menuImageSource()
    if (image.url) {
      const sent = await tg.call('sendPhoto', { chat_id: chat, photo: image.url, caption, parse_mode: 'HTML', reply_markup })
      welcomePhotoId = sent?.photo?.at(-1)?.file_id || null
      return sent
    }
    const sent = await tg.callForm('sendPhoto', { chat_id: String(chat), caption, parse_mode: 'HTML', reply_markup }, { photo: { name: image.name || 'baymax.jpg', buffer: fs.readFileSync(image.file) } })
    welcomePhotoId = sent?.photo?.at(-1)?.file_id || null
    return sent
  } catch (error) {
    welcomePhotoId = null
    return send(chat, caption, { reply_markup })
  }
}

// Sets the bot's own Telegram profile photo (newer Bot API). Falls back to a BotFather hint.
async function applyProfilePhoto() {
  try {
    await tg.callForm('setMyProfilePhoto', { photo: { type: 'static', photo: 'attach://pp' } }, { pp: { name: 'pp.jpg', buffer: fs.readFileSync(PROFILE_PHOTO) } })
    return true
  } catch (error) {
    console.warn('[telegram] could not set the bot photo automatically:', error.message, '— set it in @BotFather → /setuserpic')
    return false
  }
}

async function handleCommand(msg) {
  const chat = msg.chat.id
  const uid = String(msg.from.id)
  const text = String(msg.text || '').trim()
  const [rawCmd, ...rest] = text.split(/\s+/)
  const cmd = rawCmd.toLowerCase().replace(/@.*$/, '')
  const arg = rest.join(' ').trim()
  const admin = isAdmin(uid)

  const known = db.users[uid]
  db.users[uid] = { ...(known || { joinedAt: Date.now() }), name: msg.from.first_name || '', username: msg.from.username || '' }
  if (!known) saveIndexSoon()
  if (db.users[uid].banned && !admin) return send(chat, '⛔ You are banned from using this bot.')
  if (db.settings.maintenance && !admin) return send(chat, '🔧 The bot is under maintenance. Try again later.')

  switch (cmd) {
    case '/start': case '/help': case '/menu':
      return sendWelcome(chat, msg.from, admin)
    case '/pair':
      if (!arg) { awaitingNumber.set(uid, Date.now()); return send(chat, '📱 Send your WhatsApp number with country code, digits only.\nExample: <code>254712345678</code>', { reply_markup: { force_reply: true } }) }
      return handlePair(msg, arg)
    case '/helptext': return send(chat, USER_HELP + (admin ? ADMIN_HELP : ''), { reply_markup: menuKeyboard(admin) })
    case '/mysessions': {
      const mine = userSessions(uid)
      if (!mine.length) return send(chat, 'You have no linked numbers. Use /pair to link one.')
      const lines = []
      for (const p of mine) { const st = await statusLine(p); lines.push(`${st.icon} <code>+${p}</code> — ${esc(st.text)}`) }
      return send(chat, `📱 <b>Your numbers</b>\n${lines.join('\n')}`)
    }
    case '/delpair': {
      if (!arg) {
        const mine = userSessions(uid)
        if (!mine.length) return send(chat, 'You have no linked numbers.')
        return send(chat, 'Which number should I remove?', { reply_markup: { inline_keyboard: mine.map((p) => [{ text: `🗑 +${p}`, callback_data: `cmd:/delpair ${p}` }]) } })
      }
      const phone = cleanPhone(arg)
      const rec = db.sessions[phone]
      if (!rec || (String(rec.owner) !== uid && !admin)) return send(chat, '❌ You have no bot on that number. Check /mysessions.')
      await removeSession(phone, { by: uid })
      return send(chat, `🗑 Bot removed from <code>+${phone}</code>. You can also remove the device from WhatsApp → Linked devices.`)
    }
  }

  if (!admin) return send(chat, 'Unknown command. Send /help.')

  switch (cmd) {
    case '/addadmin': case '/deladmin': {
      if (!isMainAdmin(uid)) return send(chat, 'Only a main admin (set in the console) can change admins.')
      const id = (arg || String(msg.reply_to_message?.forward_from?.id || '')).replace(/[^0-9]/g, '')
      if (!id) return send(chat, `Usage: ${cmd} 123456789 (their Telegram user id from @userinfobot)`)
      db.admins = db.admins || []
      if (cmd === '/addadmin') { if (!db.admins.includes(id)) db.admins.push(id) }
      else { if (isMainAdmin(id)) return send(chat, 'Main admins can only be removed in the console / telegram.config.js.'); db.admins = db.admins.filter((a) => a !== id) }
      saveIndexSoon()
      if (cmd === '/addadmin') await send(id, `👑 You are now an admin of <b>${esc(BOT_NAME)}</b>. Send /start to see the admin buttons.`)
      return send(chat, cmd === '/addadmin' ? `👑 ${userLabel(id)} is now an admin.` : `✅ ${userLabel(id)} is no longer an admin.`)
    }
    case '/admins': {
      const lines = allAdmins().map((id) => `${isMainAdmin(id) ? '👑' : '⭐'} ${userLabel(id)}`)
      return send(chat, `👑 <b>Admins</b> (${lines.length})\n${lines.join('\n')}\n\n👑 main (console) · ⭐ added on Telegram`)
    }
    case '/setpp': {
      const ok = await applyProfilePhoto()
      return send(chat, ok ? '🖼 Bot profile photo updated.' : '⚠️ Telegram did not allow the bot to change its own photo here. Set it once in @BotFather → /setuserpic with assets/telegram-profile.jpeg.')
    }
    case '/sessions': {
      const all = Object.entries(db.sessions)
      if (!all.length) return send(chat, 'No paired numbers yet.')
      for (let i = 0; i < all.length; i += 20) {
        const lines = [], keyboard = []
        for (const [p, r] of all.slice(i, i + 20)) {
          const st = await statusLine(p)
          lines.push(`${st.icon} <code>+${p}</code> — ${esc(st.text)} · ${userLabel(r.owner)}`)
          keyboard.push([{ text: `🗑 ${p}`, callback_data: `del:${p}` }, { text: `⛔ ${p}`, callback_data: `rs:${p}` }, { text: `🔄 ${p}`, callback_data: `rr:${p}` }])
        }
        await send(chat, `📋 <b>Sessions</b> (${all.length})\n${lines.join('\n')}`, { reply_markup: { inline_keyboard: keyboard } })
      }
      return
    }
    case '/delsession': case '/del': {
      const phone = cleanPhone(arg)
      if (!(await removeSession(phone, { by: uid, reason: 'removed by admin' }))) return send(chat, '❌ No session for that number.')
      return send(chat, `🗑 Deleted session <code>+${phone}</code>.`)
    }
    case '/restart': {
      const phone = cleanPhone(arg)
      const s = procs.get(phone)
      if (!s) return send(chat, '❌ That bot is not running.')
      try { s.proc.kill('SIGTERM') } catch {}
      return send(chat, `🔄 Restarting <code>+${phone}</code>…`)
    }
    case '/restrict': {
      const phone = cleanPhone(arg)
      if (!phone) return send(chat, 'Usage: /restrict 2547XXXXXXXX')
      if (!db.restrictedPhones.includes(phone)) db.restrictedPhones.push(phone)
      await removeSession(phone, { by: uid, reason: 'number restricted by admin' })
      saveIndexSoon()
      return send(chat, `⛔ <code>+${phone}</code> is restricted and its session deleted.`)
    }
    case '/unrestrict': {
      const phone = cleanPhone(arg)
      db.restrictedPhones = db.restrictedPhones.filter((p) => p !== phone)
      saveIndexSoon()
      return send(chat, `✅ <code>+${phone}</code> can pair again.`)
    }
    case '/restricted':
      return send(chat, db.restrictedPhones.length ? `⛔ Restricted:\n${db.restrictedPhones.map((p) => `<code>+${p}</code>`).join('\n')}` : 'No restricted numbers.')
    case '/ban': case '/unban': {
      const id = arg.replace(/[^0-9]/g, '')
      if (!id) return send(chat, `Usage: ${cmd} 123456789`)
      if (isAdmin(id)) return send(chat, 'You cannot ban an admin.')
      db.users[id] = { ...(db.users[id] || {}), banned: cmd === '/ban' }
      if (cmd === '/ban') for (const p of userSessions(id)) await removeSession(p, { by: uid, reason: 'your account was banned' })
      saveIndexSoon()
      return send(chat, cmd === '/ban' ? `⛔ Banned ${userLabel(id)} and removed their sessions.` : `✅ Unbanned ${userLabel(id)}.`)
    }
    case '/users': {
      const ids = Object.keys(db.users)
      if (!ids.length) return send(chat, 'No users yet.')
      const lines = ids.slice(0, 80).map((id) => `${db.users[id].banned ? '⛔' : '👤'} ${userLabel(id)} · ${userSessions(id).length} number(s)`)
      return send(chat, `👥 <b>Users</b> (${ids.length})\n${lines.join('\n')}`)
    }
    case '/setlimit': {
      const n = Math.max(0, Math.min(50, Number(arg) || 0))
      db.settings.maxPerUser = n
      saveIndexSoon()
      return send(chat, `✅ Each member may now pair ${n} number(s).`)
    }
    case '/pairing': case '/maintenance': {
      const on = /^(on|1|true|yes)$/i.test(arg)
      if (cmd === '/pairing') db.settings.pairingOpen = on
      else db.settings.maintenance = on
      saveIndexSoon()
      return send(chat, `✅ ${cmd.slice(1)} is now ${on ? 'ON' : 'OFF'}.`)
    }
    case '/broadcast': {
      if (!arg) return send(chat, 'Usage: /broadcast your message')
      let ok = 0
      for (const id of Object.keys(db.users)) { if (db.users[id].banned) continue; if (await send(id, `📢 ${esc(arg)}`)) ok++; await sleep(60) }
      return send(chat, `📢 Sent to ${ok} user(s).`)
    }
    case '/backup': {
      try {
        const n = await backupSessions()
        return send(chat, n ? `💾 Saved ${n} session(s) in one backup file in the storage chat.` : 'No linked sessions are ready to back up.')
      } catch (error) {
        console.error('[telegram] manual backup failed:', error.message)
        return send(chat, `❌ Backup failed: ${esc(error.message)}`)
      }
    }
    case '/restore': {
      try {
        const restored = await restoreAll()
        let started = 0
        for (const [phone, rec] of Object.entries(db.sessions)) {
          if (rec.pending || db.restrictedPhones.includes(phone) || procs.has(phone) || !hasCreds(path.join(SESSIONS_DIR, phone))) continue
          startSessionStaggered(phone)
          started++
        }
        return send(chat, `♻️ Restored ${restored.length} session file(s) and started ${started} bot(s).`)
      } catch (error) {
        console.error('[telegram] manual restore failed:', error.message)
        return send(chat, `❌ Restore failed: ${esc(error.message)}`)
      }
    }
    case '/stats': {
      let online = 0
      for (const s of procs.values()) if ((await childStatus(s)).connected) online++
      return send(chat, [`📊 <b>${esc(BOT_NAME)}</b>`, `Sessions: ${Object.keys(db.sessions).length}/${MAX_SESSIONS}`, `Online: ${online}`,
        `Users: ${Object.keys(db.users).length}`, `Restricted numbers: ${db.restrictedPhones.length}`, `Per-member limit: ${db.settings.maxPerUser}`,
        `Pairing: ${db.settings.pairingOpen ? 'open' : 'closed'} · Maintenance: ${db.settings.maintenance ? 'on' : 'off'}`,
        `Uptime: ${Math.floor(process.uptime() / 60)} min`].join('\n'))
    }
    default: return send(chat, 'Unknown command. Send /help.')
  }
}

async function handleCallback(q) {
  const uid = String(q.from.id)
  if (String(q.data || '').startsWith('cmd:')) {
    // Menu buttons: run the matching slash command for whoever tapped it.
    await tg.call('answerCallbackQuery', { callback_query_id: q.id }).catch(() => {})
    const command = String(q.data).slice(4)
    if (!q.message) return
    return handleCommand({ chat: q.message.chat, from: q.from, text: command })
  }
  if (!isAdmin(uid)) return tg.call('answerCallbackQuery', { callback_query_id: q.id, text: 'Admins only.' }).catch(() => {})
  const [action, phone] = String(q.data || '').split(':')
  let note = ''
  if (action === 'del') { await removeSession(phone, { by: uid, reason: 'removed by admin' }); note = `Deleted +${phone}` }
  else if (action === 'rs') {
    if (!db.restrictedPhones.includes(phone)) db.restrictedPhones.push(phone)
    await removeSession(phone, { by: uid, reason: 'number restricted by admin' }); saveIndexSoon(); note = `Restricted +${phone}`
  } else if (action === 'rr') { const s = procs.get(phone); if (s) { try { s.proc.kill('SIGTERM') } catch {} } note = s ? `Restarting +${phone}` : 'Not running' }
  await tg.call('answerCallbackQuery', { callback_query_id: q.id, text: note }).catch(() => {})
  if (note && q.message) await send(q.message.chat.id, `✅ ${esc(note)}`)
}

async function poll() {
  let offset = 0
  const pollLog = createPollErrorLogger()
  let failures = 0
  await tg.call('deleteWebhook', {}).catch((e) => {
    const info = classifyTelegramError(e)
    console.warn(`[telegram] deleteWebhook failed (${info.kind}): ${info.detail} — ${info.hint}`)
  })
  const profile = appearance.botProfile(BOT_NAME)
  await tg.call('setMyCommands', { commands: profile.commands }).catch(() => {})
  await tg.call('setMyName', { name: profile.name }).catch(() => {})
  await tg.call('setMyDescription', { description: profile.description }).catch(() => {})
  await tg.call('setMyShortDescription', { short_description: profile.shortDescription }).catch(() => {})
  void applyProfilePhoto()
  while (!shuttingDown) {
    try {
      // 25s long-poll (was 50s): many panels/proxies kill connections held
      // longer than ~30s, which showed up as endless "fetch failed".
      const updates = await tg.call('getUpdates', { offset, timeout: 25, allowed_updates: ['message', 'callback_query'] }, 40000)
      failures = 0
      pollLog.success()
      for (const u of updates) {
        offset = u.update_id + 1
        const m = u.message
        if (m?.text && !m.text.startsWith('/') && m.chat.type === 'private' && Date.now() - (awaitingNumber.get(String(m.from.id)) || 0) < 5 * 60 * 1000 && /^\+?[\d\s-]{7,20}$/.test(m.text.trim())) {
          awaitingNumber.delete(String(m.from.id))
          handlePair(m, m.text).catch((e) => console.error('[telegram] pair error:', e.message))
        } else if (m?.text && !m.text.startsWith('/') && m.chat.type === 'private') sendWelcome(m.chat.id, m.from, isAdmin(m.from.id)).catch(() => {})
        else if (u.message?.text?.startsWith('/') && u.message.chat.type === 'private') handleCommand(u.message).catch((e) => console.error('[telegram] command error:', e.message))
        else if (u.callback_query) handleCallback(u.callback_query).catch((e) => console.error('[telegram] button error:', e.message))
      }
    } catch (error) {
      failures += 1
      const retryMs = pollBackoffMs(failures, classifyTelegramError(error))
      pollLog.failure(error, retryMs)
      await sleep(retryMs)
    }
  }
}

// ---------- Startup ----------
require('./lib/fatal-recovery').installFatalRecovery({ name: 'telegram' })

;(async () => {
  for (const [phone, rec] of Object.entries(db.sessions)) {
    if (!rec.pending && !db.restrictedPhones.includes(phone) && hasCreds(path.join(SESSIONS_DIR, phone))) {
      startSessionStaggered(phone)
    }
  }
  const probe = await tg.checkConnectivity()
  if (probe.ok) console.log(`[telegram] signed in as @${probe.me.username} (api ${probe.base}, ${probe.ms}ms)`)
  else {
    console.error(`[telegram] cannot reach Telegram (${probe.info.kind}): ${probe.info.detail}`)
    console.error(`[telegram] ${probe.info.hint}`)
    console.error('[telegram] local WhatsApp sessions will still start; Telegram polling will keep retrying with backoff.')
  }
  await loadIndex()
  // Local paired sessions must start even when Telegram backup storage is unreachable.
  for (const [phone, rec] of Object.entries(db.sessions)) {
    if (rec.pending) { delete db.sessions[phone]; continue }
    if (db.restrictedPhones.includes(phone)) continue
    if (!procs.has(phone) && hasCreds(path.join(SESSIONS_DIR, phone))) { startSessionStaggered(phone) }
  }
  saveLocalIndex()
  await restoreAll()
  for (const [phone, rec] of Object.entries(db.sessions)) {
    if (!rec.pending && !db.restrictedPhones.includes(phone) && !procs.has(phone) && hasCreds(path.join(SESSIONS_DIR, phone))) {
      startSessionStaggered(phone)
    }
  }
  const count = procs.size + queuedStarts.size
  if (count) await notifyAdmins(`♻️ ${esc(BOT_NAME)} restarted: ${count} bot(s) starting (staggered to avoid WhatsApp throttling).`)
  void poll()
})()

// Notice numbers the owner unlinked from their phone. Session backups are manual via /backup.
setInterval(async () => {
  for (const [phone, s] of procs) {
    const dir = path.join(SESSIONS_DIR, phone)
    if (s.everConnected && Date.now() - s.startedAt > 120000 && !hasCreds(dir)) {
      const owner = db.sessions[phone]?.owner
      console.warn(`[telegram] ${phone} was unlinked from WhatsApp; removing it`)
      await stopSession(phone); await forgetSession(phone)
      if (owner) await send(owner, `⚠️ <code>+${phone}</code> was logged out from WhatsApp. Send /pair ${phone} to link it again.`)
      continue
    }
  }
}, SESSION_CHECK_INTERVAL).unref()

// Detect children that hang without closing their WhatsApp socket or HTTP server.
let checkingChildren = false
const childWatchdog = setInterval(async () => {
  if (shuttingDown || checkingChildren) return
  checkingChildren = true
  try {
    await Promise.all([...procs.values()].map(async (s, i) => {
      if (i) await sleep(Math.min(i * 60, 3000))
      if (s.stopping || s.proc.exitCode !== null || s.proc.signalCode !== null || Date.now() - s.startedAt < 120000) return
      try {
        const status = await childJson(s, '/api/status')
        if (status.status !== 200) throw new Error('Unhealthy child')
        if (status.body?.connected) s.everConnected = true
        // A zombie socket keeps HTTP up while delivering no messages, so
        // status 200 is not health. Disconnected-after-connected, or no
        // incoming message for 50+ minutes, counts as unresponsive.
        const zombie = s.everConnected && ((status.body?.connected === false && Number(status.body?.lastEventSecondsAgo) > 180) ||
          (status.body?.connected && Number(status.body?.lastMessageSecondsAgo) > 50 * 60))
        if (zombie) throw new Error(`zombie socket connected=${status.body?.connected} lastMessageSecondsAgo=${status.body?.lastMessageSecondsAgo}`)
        s.watchdogFailures = 0
      } catch {
        s.watchdogFailures = (s.watchdogFailures || 0) + 1
        if (s.watchdogFailures < 3 || procs.get(s.phone) !== s || shuttingDown) return
        console.warn(`[telegram] bot ${s.phone} is unresponsive; restarting with its saved login`)
        try { s.proc.kill('SIGTERM') } catch {}
        setTimeout(() => {
          if (!shuttingDown && procs.get(s.phone) === s && !s.stopping && s.proc.exitCode === null && s.proc.signalCode === null) {
            try { s.proc.kill('SIGKILL') } catch {}
          }
        }, 8000).unref()
      }
    }))
  } finally { checkingChildren = false }
}, 30000)
childWatchdog.unref()

// Small web endpoint so Pterodactyl / uptime checks see the server as running.
const app = express()
app.get(['/', '/health'], (_req, res) => res.json({ ok: true, service: `${BOT_NAME} telegram pairing`, sessions: Object.keys(db.sessions).length, running: procs.size }))
app.listen(PORT, HOST, () => { console.log(`[telegram] listening on ${HOST}:${PORT}`); console.log('WHITE_MD_READY') })

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    if (shuttingDown) return
    shuttingDown = true
    clearInterval(childWatchdog)
    saveLocalIndex()
    const children = [...procs.values()]
    for (const s of children) { s.stopping = true; s.cancelRecovery?.(); try { s.proc.kill('SIGTERM') } catch {} }
    const deadline = Date.now() + 8000
    while (Date.now() < deadline && children.some((s) => s.proc.exitCode === null && s.proc.signalCode === null)) await sleep(250)
    for (const s of children) if (s.proc.exitCode === null && s.proc.signalCode === null) { try { s.proc.kill('SIGKILL') } catch {} }
    // Persist the index; session documents are uploaded only when an admin requests a backup.
    await Promise.race([
      (async () => { clearTimeout(indexTimer); await saveIndex() })(),
      sleep(9000)
    ])
    process.exit(0)
  })
}
