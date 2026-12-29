'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const appearance = require('../src/lib/telegram-appearance')

test('welcome caption is BAYMAX themed with pairing steps and credit', () => {
  const caption = appearance.welcomeCaption({ botName: 'BAYMAX MD', firstName: 'Tylor', sessions: 3, maxSessions: 17, admin: true })
  assert.match(caption, /🩺✨ <b>BAYMAX MD<\/b> ✨🩺/)
  assert.match(caption, /healthcare companion/)
  assert.match(caption, /Pair WhatsApp/)
  assert.match(caption, /Sessions online: <b>3\/17<\/b>/)
  assert.match(caption, /Owner: <b>Cyberdogg<\/b>/)
  assert.match(caption, /© Cyberdogg • Credits: Tylor White/)
  assert.ok(caption.length <= 1024, 'Telegram photo caption limit')
})

test('keyboard keeps every existing callback', () => {
  const user = appearance.menuKeyboard(false).inline_keyboard.flat().map((b) => b.callback_data)
  assert.deepEqual(user, ['cmd:/pair', 'cmd:/mysessions', 'cmd:/delpair', 'cmd:/helptext'])
  const admin = appearance.menuKeyboard(true, { pairingOpen: true, maintenance: false }).inline_keyboard.flat().map((b) => b.callback_data)
  for (const cb of ['cmd:/sessions', 'cmd:/stats', 'cmd:/users', 'cmd:/admins', 'cmd:/backup', 'cmd:/restore', 'cmd:/restricted', 'cmd:/pairing off', 'cmd:/maintenance on']) {
    assert.ok(admin.includes(cb), cb)
  }
})

test('menu image defaults to bundled BAYMAX image, env URL overrides', () => {
  const bundled = appearance.menuImageSource({})
  assert.match(bundled.file, /telegram-menu\.jpeg$/)
  assert.equal(bundled.name, 'baymax.jpg')
  assert.ok(fs.existsSync(bundled.file))
  assert.deepEqual(appearance.menuImageSource({ TELEGRAM_MENU_IMAGE_URL: 'https://files.catbox.moe/jczhaw.jpeg' }), { url: 'https://files.catbox.moe/jczhaw.jpeg' })
  assert.match(appearance.menuImageSource({ TELEGRAM_MENU_IMAGE_URL: 'off' }).file, /telegram-menu\.jpeg$/)
  assert.match(appearance.profilePhotoPath({}), /telegram-profile\.jpeg$/)
  assert.ok(fs.existsSync(appearance.profilePhotoPath({})))
})

test('bundled telegram images are valid JPEGs', () => {
  for (const file of [appearance.menuImageSource({}).file, appearance.profilePhotoPath({})]) {
    const buf = fs.readFileSync(file)
    assert.equal(buf[0], 0xff); assert.equal(buf[1], 0xd8); assert.equal(buf[2], 0xff)
    assert.ok(buf.length > 10000 && buf.length < 1024 * 1024)
  }
})

test('bot profile strings fit Telegram limits', () => {
  const profile = appearance.botProfile('BAYMAX MD')
  assert.match(profile.name, /BAYMAX MD/)
  assert.ok(profile.description.length <= 512)
  assert.ok(profile.shortDescription.length <= 120)
  assert.match(profile.description, /Owner: Cyberdogg/)
  assert.match(profile.description, /Credits: Tylor White/)
  assert.match(profile.shortDescription, /© Cyberdogg • Credits: Tylor White/)
  assert.deepEqual(profile.commands.map((c) => c.command), ['start', 'pair', 'mysessions', 'delpair', 'menu', 'help'])
})

test('telegram-manager wires appearance and no whitemd.jpg remains', () => {
  const src = fs.readFileSync(require('node:path').join(__dirname, '..', 'src', 'telegram-manager.js'), 'utf8')
  assert.match(src, /appearance\.welcomeCaption/)
  assert.match(src, /setMyShortDescription/)
  assert.doesNotMatch(src, /whitemd\.jpg/)
})
