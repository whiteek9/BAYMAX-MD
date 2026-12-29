'use strict'

// BAYMAX MD built-in owner (in addition to deployer + OWNER_NUMBER env).
const DEFAULT_OWNER_NUMBERS = ['263778817765']

function numberFromJid(value) {
  return String(value || '').split(':')[0].split('@')[0].replace(/[^0-9]/g, '')
}

// OWNER_NUMBER may be one number or a comma/space separated list,
// with or without + / spaces, e.g. "+263 77 881 7765, 254700000000".
function parseOwnerNumbers(input) {
  const raw = Array.isArray(input) ? input.join(',') : String(input || '')
  const out = []
  for (const part of raw.split(/[,;\n]+/)) {
    const digits = part.replace(/[^0-9]/g, '')
    if (digits.length >= 7 && !out.includes(digits)) out.push(digits)
  }
  return out
}

function ownerNumbers(configured) {
  const out = [...DEFAULT_OWNER_NUMBERS]
  for (const n of parseOwnerNumbers(configured)) if (!out.includes(n)) out.push(n)
  return out
}

function isOwnerNumber(value, configured) {
  if (/@(lid|hosted\.lid)$/i.test(String(value || ''))) return false
  const n = numberFromJid(value)
  return Boolean(n && ownerNumbers(configured).includes(n))
}

function isOwner(message, jid, configured) {
  if (message?.key?.fromMe) return true
  const key = message?.key || {}
  const candidates = [key.participant, key.participantPn, key.participantAlt, key.senderPn, key.remoteJid, key.remoteJidAlt, jid]
  return candidates.some((c) => isOwnerNumber(c, configured))
}

module.exports = { DEFAULT_OWNER_NUMBERS, isOwner, isOwnerNumber, numberFromJid, ownerNumbers, parseOwnerNumbers }
