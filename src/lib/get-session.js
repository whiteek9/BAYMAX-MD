'use strict'

// Startup "BAYMAX IS ALIVE" notice + secure Get Session button/command.
//
// SECURITY: a SESSION_ID is a full login credential. It is only ever sent
// in a private DM to the session's own number (the deployer who paired this
// bot). Built-in/configured owners who are NOT the deployer of this session
// cannot retrieve it, and it is never posted in a group.

const DEFAULT_STARTUP_IMAGE_URL = 'https://files.catbox.moe/jczhaw.jpeg'
const GET_SESSION_BUTTON_ID = 'baymax:get-session'
const GET_SESSION_BUTTON_TEXT = 'Get Session'

function startupImageUrl(env = process.env) {
  const value = String(env.STARTUP_IMAGE_URL ?? '').trim()
  if (!value) return DEFAULT_STARTUP_IMAGE_URL
  if (/^(off|none|false)$/i.test(value)) return ''
  return value
}

function startupCaption({ botName = 'BAYMAX MD', recipient = '', prefix = '.', mode = '', ownerName = 'Cyberdogg', credits = 'Tylor White' } = {}) {
  const number = String(recipient).split(':')[0].split('@')[0].replace(/[^0-9]/g, '')
  return [
    '🩺✨ *YOUR BAYMAX IS ALIVE* ✨🩺',
    '',
    `🤖 *Bot:* ${botName}`,
    `👑 *Owner:* ${ownerName}`,
    ...(number ? [`📱 *Number:* +${number}`] : []),
    `⚡ *Prefix:* ${prefix}`,
    ...(mode ? [`🌐 *Mode:* ${mode}`] : []),
    '',
    '✅ Connected and ready to help.',
    `🔐 Tap *${GET_SESSION_BUTTON_TEXT}* below to receive your SESSION_ID privately — keep it secret, you may need it later to restore this session.`,
    `You can also send ${prefix}getsession (or ${prefix}backup) anytime.`,
    '',
    `Send ${prefix}menu to open the menu.`,
    '',
    `_© ${ownerName} • Credits: ${credits}_`
  ].join('\n')
}

function startupButtons() {
  return [{ id: GET_SESSION_BUTTON_ID, text: GET_SESSION_BUTTON_TEXT }]
}

// A pressed Get Session button (by id, or by label on WhatsApp versions that
// only return the label) routes to the .getsession command.
function getSessionCommandFor(pressed, prefix = '.') {
  const value = String(pressed || '').trim()
  if (value === GET_SESSION_BUTTON_ID || /^get session$/i.test(value)) return `${prefix}getsession`
  return ''
}

function numberFromJid(value) {
  return String(value || '').split(':')[0].split('@')[0].replace(/[^0-9]/g, '')
}

function deployerNumberFrom({ socket, deployerJid } = {}) {
  // Only a real phone-number JID yields a number; LID digits are not a number.
  if (/@(s\.whatsapp\.net|c\.us)$/i.test(String(deployerJid || ''))) return numberFromJid(deployerJid)
  const userId = String(socket?.user?.id || '')
  if (/@(s\.whatsapp\.net|c\.us)$/i.test(userId)) return numberFromJid(userId)
  return numberFromJid(socket?.user?.phoneNumber || socket?.user?.pn || '')
}

function deployerDmJid({ socket, deployerJid } = {}) {
  const number = deployerNumberFrom({ socket, deployerJid })
  if (number) return `${number}@s.whatsapp.net`
  // PN unknown (own id is a LID): deliver to the LID JID itself.
  const lid = [deployerJid, socket?.user?.lid, socket?.user?.id]
    .find((jid) => /@(lid|hosted\.lid)$/i.test(String(jid || '')))
  return lid ? String(lid).replace(/:\d+(?=@)/, '') : ''
}

// Only the session's own number may retrieve its SESSION_ID: a fromMe
// message (deployer writing/tapping from the linked account), or a sender
// whose phone number (incl. LID-resolved participantPn/senderPn) matches.
function isDeployerRequest({ socket, message, jid, deployerJid } = {}) {
  if (message?.key?.fromMe) return true
  const deployer = deployerNumberFrom({ socket, deployerJid })
  const deployerLid = numberFromJid([deployerJid, socket?.user?.lid, socket?.user?.id]
    .find((candidate) => /@(lid|hosted\.lid)$/i.test(String(candidate || ''))) || '')
  if (!deployer && !deployerLid) return false
  const key = message?.key || {}
  const candidates = [key.participant, key.participantPn, key.participantAlt, key.senderPn,
    key.senderLid, key.remoteJid, key.remoteJidAlt, jid]
  return candidates.some((candidate) => {
    const value = String(candidate || '')
    if (/@(lid|hosted\.lid)$/i.test(value)) return Boolean(deployerLid) && numberFromJid(value) === deployerLid
    return Boolean(deployer) && numberFromJid(value) === deployer
  })
}

async function deliverSessionId({ socket, message, jid, deployerJid, exportSessionBundle, dataDir = '', authDir = '' } = {}) {
  const dmJid = deployerDmJid({ socket, deployerJid })

  if (!dmJid || !isDeployerRequest({ socket, message, jid, deployerJid })) {
    await socket.sendMessage(jid, {
      text: '🔒 Only the deployer of this bot (the linked number itself) can get its SESSION_ID, and it is only sent to their private DM.'
    }, { quoted: message })
    return { ok: false, reason: 'not-deployer' }
  }

  const sessionId = typeof exportSessionBundle === 'function' ? exportSessionBundle() : null
  if (!sessionId) {
    await socket.sendMessage(dmJid, { text: 'No saved WhatsApp session found to export yet. Try again once the bot has fully connected.' })
    if (jid !== dmJid) {
      await socket.sendMessage(jid, { text: '⚠️ No saved session to export yet — details sent to your DM.' }, { quoted: message })
    }
    return { ok: false, reason: 'no-session' }
  }

  const folders = [
    ...(dataDir ? [`*Storage folder:* ${dataDir}`] : []),
    ...(authDir ? [`*Auth folder:* ${authDir}`] : [])
  ]
  await socket.sendMessage(dmJid, {
    text: [
      '🔐 *BAYMAX MD Portable SESSION_ID*',
      '',
      'Keep this secret! Anyone with it can restore/control this bot session. Paste it into your host\'s *SESSION_ID* environment variable so your bot restores automatically if the disk resets.',
      ...(folders.length ? ['', ...folders] : []),
      '',
      'Your SESSION_ID is in the next message — tap and copy it:'
    ].join('\n')
  })
  await socket.sendMessage(dmJid, { text: sessionId })

  if (jid !== dmJid) {
    await socket.sendMessage(jid, { text: '✅ Sent your private SESSION_ID to your own DM.' }, { quoted: message })
  }
  return { ok: true, reason: 'sent' }
}

module.exports = {
  DEFAULT_STARTUP_IMAGE_URL,
  GET_SESSION_BUTTON_ID,
  GET_SESSION_BUTTON_TEXT,
  startupImageUrl,
  startupCaption,
  startupButtons,
  getSessionCommandFor,
  isDeployerRequest,
  deployerDmJid,
  deliverSessionId
}
