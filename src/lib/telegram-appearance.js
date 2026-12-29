'use strict'

// BAYMAX MD Telegram appearance: welcome card, keyboard, help text and the
// bot profile strings. Kept in one place so the look can change without
// touching pairing/session behaviour in telegram-manager.js.
const fs = require('node:fs')
const path = require('node:path')

const DEFAULT_MENU_IMAGE_URL = 'https://files.catbox.moe/jczhaw.jpeg'
const ASSETS = path.join(__dirname, '..', '..', 'assets')

// Welcome/menu photo: env URL wins, else the bundled BAYMAX image.
function menuImageSource(env = process.env) {
  const url = String(env.TELEGRAM_MENU_IMAGE_URL || '').trim()
  if (url && url.toLowerCase() !== 'off') return { url }
  return { file: path.join(ASSETS, 'telegram-menu.jpeg'), name: 'baymax.jpg' }
}

// Bot profile photo file (square BAYMAX crop), env-overridable path.
function profilePhotoPath(env = process.env) {
  const custom = String(env.TELEGRAM_PROFILE_PHOTO || '').trim()
  if (custom && fs.existsSync(custom)) return custom
  return path.join(ASSETS, 'telegram-profile.jpeg')
}

function welcomeCaption({ botName = 'BAYMAX MD', firstName = '', esc = (s) => String(s), sessions = 0, maxSessions = 0, admin = false } = {}) {
  const lines = [
    `🩺✨ <b>${esc(String(botName).toUpperCase())}</b> ✨🩺`,
    '<i>Your personal healthcare companion — for your WhatsApp.</i>',
    '',
    `👋 Hello${firstName ? `, ${esc(firstName)}` : ''}! I am <b>${esc(botName)}</b>.`,
    'Link your WhatsApp number and I will run on it for you — commands, groups, downloads, anti-delete and more, 24/7.',
    '',
    '🚀 <b>Quick start</b>',
    '1️⃣ Tap <b>🔗 Pair WhatsApp</b> below',
    '2️⃣ Send your number with country code (e.g. <code>263778817765</code>)',
    '3️⃣ Enter the pairing code in WhatsApp → Linked devices',
    '',
    '👑 Owner: <b>Cyberdogg</b>',
    `📦 Sessions online: <b>${sessions}/${maxSessions}</b>`,
    admin ? '👑 You are an admin of this bot.' : '',
    '',
    '👇 Choose an option below',
    '',
    '<i>© Cyberdogg • Credits: Tylor White</i>'
  ]
  return lines.filter((l, i, a) => l !== '' || a[i - 1] !== '').join('\n')
}

function menuKeyboard(admin, settings = {}) {
  const rows = [
    [{ text: '🔗 Pair WhatsApp', callback_data: 'cmd:/pair' }, { text: '📱 My Numbers', callback_data: 'cmd:/mysessions' }],
    [{ text: '🗑️ Remove a Number', callback_data: 'cmd:/delpair' }, { text: '❓ Help & Commands', callback_data: 'cmd:/helptext' }]
  ]
  if (admin) rows.push(
    [{ text: '📋 All Sessions', callback_data: 'cmd:/sessions' }, { text: '📊 Server Stats', callback_data: 'cmd:/stats' }],
    [{ text: '👥 Users', callback_data: 'cmd:/users' }, { text: '👑 Admins', callback_data: 'cmd:/admins' }],
    [{ text: '💾 Backup Now', callback_data: 'cmd:/backup' }, { text: '♻️ Restore Backup', callback_data: 'cmd:/restore' }],
    [{ text: '⛔ Restricted Numbers', callback_data: 'cmd:/restricted' }],
    [{ text: settings.pairingOpen ? '🔒 Close Pairing' : '🔓 Open Pairing', callback_data: `cmd:/pairing ${settings.pairingOpen ? 'off' : 'on'}` },
      { text: settings.maintenance ? '✅ End Maintenance' : '🔧 Maintenance', callback_data: `cmd:/maintenance ${settings.maintenance ? 'off' : 'on'}` }]
  )
  return { inline_keyboard: rows }
}

function userHelp(botName, esc = (s) => String(s)) {
  return [
    `🩺 <b>${esc(botName)}</b> — pairing bot`, '',
    '🔗 /pair <code>2637XXXXXXXX</code> — link your WhatsApp and start the bot',
    '📱 /mysessions — your linked numbers and their status',
    '🗑️ /delpair <code>number</code> — remove your bot from a number',
    '🏠 /menu — open the main menu',
    '❓ /help — this message',
    '', '<i>© Cyberdogg • Credits: Tylor White</i>'
  ].join('\n')
}

const ADMIN_HELP = [
  '', '👑 <b>Admin Panel</b>',
  '📋 /sessions — all paired numbers (with delete / restrict buttons)',
  '🗑️ /delsession <code>number</code> — delete a member\'s session',
  '🔄 /restart <code>number</code> — restart one bot',
  '⛔ /restrict <code>number</code> — delete + block a number from pairing',
  '✅ /unrestrict <code>number</code>', '🚫 /restricted — list blocked numbers',
  '🔨 /ban <code>tg_id</code> — block a Telegram user and delete their sessions',
  '🕊️ /unban <code>tg_id</code>', '👥 /users — everyone who used the bot',
  '🔢 /setlimit <code>n</code> — numbers each member may pair',
  '🔓 /pairing on|off — open or close pairing for members',
  '🔧 /maintenance on|off — close the bot for members',
  '📢 /broadcast <code>text</code> — message every Telegram user',
  '💾 /backup — manually save all sessions as one Telegram backup file',
  '♻️ /restore — restore missing session files from Telegram and restart them',
  '📊 /stats — server overview',
  '👑 /addadmin <code>tg_id</code> — make someone an admin',
  '👋 /deladmin <code>tg_id</code> — remove an admin', '🛡️ /admins — list admins',
  '🖼️ /setpp — set the bot profile photo'
].join('\n')

function botProfile(botName = 'BAYMAX MD') {
  return {
    name: `🩺 ${botName}`,
    // Shown on the bot profile page (max 512 chars).
    description: [
      `🩺✨ ${botName} ✨🩺`,
      '',
      'Your personal healthcare companion — for your WhatsApp.',
      'Pair your number here and BAYMAX runs on it 24/7: commands, group tools, downloads, anti-delete, status saver and more.',
      '',
      'Tap Start, then 🔗 Pair WhatsApp.',
      '',
      '👑 Owner: Cyberdogg','🎖️ Credits: Tylor White'
    ].join('\n'),
    // Shown in chats list / share (max 120 chars).
    shortDescription: `🩺 ${botName} — pair your WhatsApp number and your bot runs 24/7. © Cyberdogg • Credits: Tylor White`,
    commands: [
      { command: 'start', description: '🩺 Open the BAYMAX menu' },
      { command: 'pair', description: '🔗 Link your WhatsApp number' },
      { command: 'mysessions', description: '📱 Your linked numbers' },
      { command: 'delpair', description: '🗑️ Remove your bot from a number' },
      { command: 'menu', description: '🏠 Main menu' },
      { command: 'help', description: '❓ All commands' }
    ]
  }
}

module.exports = { DEFAULT_MENU_IMAGE_URL, menuImageSource, profilePhotoPath, welcomeCaption, menuKeyboard, userHelp, ADMIN_HELP, botProfile }
