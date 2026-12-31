'use strict'

// DM reliability helpers: WhatsApp increasingly addresses DMs (and even the
// linked account itself) by hidden LID JIDs instead of phone-number JIDs.
// Treating LID digits as a phone number sends replies/startup notices to a
// wrong/nonexistent @s.whatsapp.net address — the bot looks online but
// people never receive answers. These helpers always prefer a real
// phone-number JID and only fall back to the LID JID itself.

const isLidJid = (jid) => /@(lid|hosted\.lid)$/i.test(String(jid || '').split(':')[0] + (String(jid || '').includes('@') ? '@' + String(jid).split('@')[1] : ''))
const isPnJid = (jid) => /@(s\.whatsapp\.net|c\.us)$/i.test(String(jid || ''))
const stripDevice = (jid) => String(jid || '').replace(/:\d+(?=@)/, '')
const digits = (value) => String(value || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '')

function pnJid(value) {
  if (!value) return ''
  const jid = stripDevice(value)
  if (isPnJid(jid)) return `${digits(jid)}@s.whatsapp.net`
  return ''
}

// Own (deployer) identity from socket.user / botJid. user.id may be a LID;
// user.lid is the LID, and the PN may be in phoneNumber/pn or only known
// through the learned LID->PN map (pnForJid).
function resolveOwnJid({ user, botJid, pnForJid } = {}) {
  const candidates = [user?.phoneNumber, user?.pn, user?.id, botJid]
  for (const candidate of candidates) {
    const pn = pnJid(candidate)
    if (pn) return pn
  }
  const lids = [user?.lid, user?.id, botJid].filter((jid) => isLidJid(jid))
  if (typeof pnForJid === 'function') {
    for (const lid of lids) {
      const pn = pnJid(pnForJid(lid))
      if (pn) return pn
    }
  }
  // No PN known: address the LID itself (WhatsApp accepts LID JIDs) rather
  // than inventing a phone number from LID digits.
  if (lids.length) return stripDevice(lids[0])
  const bare = digits(user?.id || botJid)
  return bare ? `${bare}@s.whatsapp.net` : ''
}

// JID replies should be sent to for an incoming message. Groups/newsletters
// are unchanged; a LID DM resolves to the sender's PN when WhatsApp told us
// (remoteJidAlt / senderPn / participantPn) or we learned it earlier.
const PN_CANDIDATE_FIELDS = ['remoteJidAlt', 'senderPn', 'participantPn', 'participantAlt', 'participant', 'remoteJidPn', 'senderJid', 'authorPn']

function replyJidForMessage(message, pnForJid) {
  const key = message?.key || {}
  const remote = stripDevice(key.remoteJid || '')
  if (!remote || remote.endsWith('@g.us') || remote.endsWith('@newsletter') || remote === 'status@broadcast') return remote
  if (isPnJid(remote)) return pnJid(remote)
  if (isLidJid(remote)) {
    for (const field of PN_CANDIDATE_FIELDS) {
      const pn = pnJid(key[field])
      if (pn) return pn
    }
    if (typeof pnForJid === 'function') {
      const pn = pnJid(pnForJid(remote))
      if (pn) return pn
    }
    return remote
  }
  return remote
}

function pnFromMappingResult(result) {
  if (!result) return ''
  if (typeof result === 'string') return pnJid(result) || (/^\d{7,15}$/.test(result) ? `${result}@s.whatsapp.net` : '')
  for (const field of ['pn', 'phoneNumber', 'jid', 'pnJid', 'remoteJid', 'id']) {
    const pn = pnFromMappingResult(result[field])
    if (pn) return pn
  }
  return ''
}

// Newer Baileys builds expose a LID mapping store on the signal
// repository (lidMapping.getPNForLID); 6.7.x does not. Probe the known
// shapes defensively with a short timeout so .menu never stalls on it.
async function pnFromSignalRepository(socket, lidJid, timeoutMs = 1500) {
  const repos = [socket?.signalRepository?.lidMapping, socket?.signalRepository,
    socket?.lidMapping, socket?.authState?.lidMapping].filter(Boolean)
  const methods = ['getPNForLID', 'getPnForLid', 'pnForLid', 'lidToPn', 'getPhoneNumberForLid', 'resolveLid']
  for (const repo of repos) {
    for (const name of methods) {
      if (typeof repo[name] !== 'function') continue
      try {
        const result = await Promise.race([
          Promise.resolve().then(() => repo[name](lidJid)),
          new Promise((resolve) => { const t = setTimeout(() => resolve(null), timeoutMs); t.unref?.() })
        ])
        const pn = pnFromMappingResult(result)
        if (pn) return pn
      } catch { /* try next shape */ }
    }
  }
  return ''
}

// Full DM reply resolution: alt fields -> learned map -> own-account LID
// (self-chat: the linked account's LID maps to its own PN) -> Baileys
// signal-repository LID mapping. Falls back to the raw LID only when the
// PN is genuinely unknown. Returns { jid, source } for logging.
async function resolveReplyJid(message, { pnForJid, socket, ownJid } = {}) {
  const key = message?.key || {}
  const remote = stripDevice(key.remoteJid || '')
  if (!remote || !isLidJid(remote)) return { jid: replyJidForMessage(message, pnForJid), source: 'direct' }
  for (const field of PN_CANDIDATE_FIELDS) {
    const pn = pnJid(key[field])
    if (pn) return { jid: pn, source: field }
  }
  if (typeof pnForJid === 'function') {
    const pn = pnJid(pnForJid(remote))
    if (pn) return { jid: pn, source: 'learned-map' }
  }
  const ownLids = [socket?.user?.lid, socket?.user?.id].filter(isLidJid).map(stripDevice)
  if (ownLids.includes(remote)) {
    const pn = pnJid(ownJid) || pnJid(socket?.user?.phoneNumber) || pnJid(socket?.user?.pn) || pnJid(socket?.user?.id)
    if (pn) return { jid: pn, source: 'own-account' }
  }
  const mapped = await pnFromSignalRepository(socket, remote)
  if (mapped) return { jid: mapped, source: 'signal-repository' }
  return { jid: remote, source: 'lid-fallback' }
}

// Quote key adjusted to the chat we actually reply in. Quoting the raw
// LID-addressed key inside the PN chat is what threw before; rewriting
// remoteJid/participant to the PN keeps the quote valid in that chat.
function messageForReply(message, replyJid) {
  const key = message?.key || {}
  const remote = stripDevice(key.remoteJid || '')
  if (!replyJid || !remote || remote === replyJid || remote.endsWith('@g.us')) return message
  return {
    ...message,
    key: {
      ...key,
      remoteJid: replyJid,
      remoteJidAlt: remote,
      participant: isPnJid(replyJid) ? replyJid : key.participant,
      participantAlt: key.participantAlt || key.participant || remote
    }
  }
}

// Every (lid, pn) pair a message key reveals, for the learned map.
function lidPnPairs(message) {
  const key = message?.key || {}
  const pairs = [
    [key.participant, key.participantPn],
    [key.participant, key.participantAlt],
    [key.participantLid, key.participantPn],
    [key.remoteJid, key.remoteJidAlt],
    [key.remoteJid, key.senderPn],
    [key.senderLid, key.senderPn],
    [key.senderLid, key.remoteJidAlt],
    [key.remoteJid, key.participantAlt],
    [key.remoteJid, key.participant],
    [key.senderLid, key.participantAlt]
  ]
  return pairs.filter(([lid, pn]) => isLidJid(lid) && isPnJid(pn))
}

// One-time BAYMAX defaults migration: sessions copied from White MD may carry
// botMode=private / antiDm=true / maintenance / cooldown persisted, which
// silently blocks everyone in DM. First run of this build resets those to
// work-everywhere defaults; the owner can turn them back on afterwards with
// .mode private / .antidm on (the marker prevents re-resetting).
function baymaxDefaultsMigration(settings = {}, access = {}) {
  if (settings.baymaxDmDefaultsApplied) return null
  return {
    settings: { ...settings, botMode: 'public', baymaxDmDefaultsApplied: true },
    access: {
      ...access,
      antiDm: false,
      maintenance: { enabled: false, reason: '' },
      cooldownSeconds: 0
    },
    changed: settings.botMode === 'private' || Boolean(access.antiDm) ||
      Boolean(access.maintenance?.enabled) || Number(access.cooldownSeconds || 0) > 0
  }
}

// Bounded retry for the startup notice: only reports success after a send
// actually succeeded, so a notice lost to a half-ready socket is retried
// instead of being marked sent forever.
async function sendWithRetry(send, { attempts = 5, baseDelayMs = 5000, sleep, onFailure, shouldRetry } = {}) {
  const wait = sleep || ((ms) => new Promise((resolve) => { const t = setTimeout(resolve, ms); t.unref?.() }))
  let lastError
  let attemptsMade = 0
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const result = await send(attempt)
      return { ok: true, attempt, result }
    } catch (error) {
      attemptsMade = attempt
      lastError = error
      if (typeof onFailure === 'function') onFailure(error, attempt)
      if (attempt >= attempts || (typeof shouldRetry === 'function' && !shouldRetry(error, attempt))) break
      await wait(baseDelayMs * attempt)
    }
  }
  return { ok: false, attempt: attemptsMade, error: lastError }
}

module.exports = {
  isLidJid,
  isPnJid,
  stripDevice,
  digits,
  pnJid,
  resolveOwnJid,
  replyJidForMessage,
  resolveReplyJid,
  messageForReply,
  pnFromSignalRepository,
  lidPnPairs,
  baymaxDefaultsMigration,
  sendWithRetry
}
