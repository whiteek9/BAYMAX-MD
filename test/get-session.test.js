'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {
  DEFAULT_STARTUP_IMAGE_URL,
  GET_SESSION_BUTTON_ID,
  startupImageUrl,
  startupCaption,
  startupButtons,
  getSessionCommandFor,
  isDeployerRequest,
  deliverSessionId
} = require('../src/lib/get-session')
const { buildNativeButtons, extractButtonId } = require('../src/lib/buttons')

const DEPLOYER = '254700000001@s.whatsapp.net'
const GROUP = '120363434540625499@g.us'

function fakeSocket(userId = '254700000001:5@s.whatsapp.net') {
  const sent = []
  return {
    user: { id: userId },
    sent,
    sendMessage: async (jid, content, options) => { sent.push({ jid, content, options }); return { key: { id: 'x' } } }
  }
}

test('startup image defaults to the BAYMAX alive image, env can override/disable', () => {
  assert.equal(DEFAULT_STARTUP_IMAGE_URL, 'https://files.catbox.moe/jczhaw.jpeg')
  assert.equal(startupImageUrl({}), DEFAULT_STARTUP_IMAGE_URL)
  assert.equal(startupImageUrl({ STARTUP_IMAGE_URL: 'https://example.com/a.jpg' }), 'https://example.com/a.jpg')
  assert.equal(startupImageUrl({ STARTUP_IMAGE_URL: 'off' }), '')
})

test('startup caption says YOUR BAYMAX IS ALIVE with details and session hint', () => {
  const caption = startupCaption({ botName: 'BAYMAX MD', recipient: DEPLOYER, prefix: '.', mode: 'public' })
  assert.match(caption, /YOUR BAYMAX IS ALIVE/)
  assert.match(caption, /Bot:\* BAYMAX MD/)
  assert.match(caption, /Owner:\* Cyberdogg/)
  assert.match(caption, /© Cyberdogg • Credits: Tylor White/)
  assert.match(caption, /Number:\* \+254700000001/)
  assert.match(caption, /Prefix:\* \./)
  assert.match(caption, /Mode:\* public/)
  assert.match(caption, /Reply \*\.getsession\*/)
  assert.match(caption, /\.getsession/)
  assert.match(caption, /\.backup/)
  assert.match(caption, /\.menu/)
})

test('startup button payload is a Get Session quick reply', () => {
  assert.deepEqual(startupButtons(), [{ id: GET_SESSION_BUTTON_ID, text: 'Get Session' }])
  const native = buildNativeButtons({ buttons: startupButtons() })
  assert.equal(native.length, 1)
  assert.equal(native[0].name, 'quick_reply')
  assert.deepEqual(JSON.parse(native[0].buttonParamsJson), { display_text: 'Get Session', id: GET_SESSION_BUTTON_ID })
})

test('button click (id or label) routes to .getsession command', () => {
  const byId = { message: { interactiveResponseMessage: { nativeFlowResponseMessage: { paramsJson: JSON.stringify({ id: GET_SESSION_BUTTON_ID }) } } } }
  assert.equal(getSessionCommandFor(extractButtonId(byId), '.'), '.getsession')
  const byLabel = { message: { interactiveResponseMessage: { body: { text: 'Get Session' } } } }
  assert.equal(getSessionCommandFor(extractButtonId(byLabel), '!'), '!getsession')
  assert.equal(getSessionCommandFor('.ping', '.'), '')
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8')
  assert.match(source, /getSessionCommandFor\(pressed, commandPrefix\)/)
  assert.doesNotMatch(source, /buttons: startupButtons\(\)/)
  assert.match(source, /Alive image failed/)
})

test('.getsession is registered alongside .backup', () => {
  const plugin = require('../src/plugins/backup')
  assert.ok(plugin.command.includes('getsession'))
  assert.ok(plugin.command.includes('backup'))
  const menu = fs.readFileSync(path.join(__dirname, '..', 'MENU.js'), 'utf8')
  assert.ok(menu.includes("'getsession'"))
})

test('deployer tap delivers SESSION_ID privately as warning + copyable message', async () => {
  const socket = fakeSocket()
  const message = { key: { fromMe: true, remoteJid: DEPLOYER } }
  const result = await deliverSessionId({
    socket, message, jid: DEPLOYER, deployerJid: DEPLOYER,
    exportSessionBundle: () => 'SECRET-SESSION-ID', dataDir: '/data', authDir: '/data/auth'
  })
  assert.equal(result.ok, true)
  assert.equal(socket.sent.length, 2)
  assert.ok(socket.sent.every((m) => m.jid === DEPLOYER))
  assert.match(socket.sent[0].content.text, /Keep this secret/)
  assert.equal(socket.sent[1].content.text, 'SECRET-SESSION-ID')
})

test('deployer in a group gets DM delivery, group only sees an ack', async () => {
  const socket = fakeSocket()
  const message = { key: { fromMe: false, remoteJid: GROUP, participant: '999@lid', participantPn: DEPLOYER } }
  assert.equal(isDeployerRequest({ socket, message, jid: GROUP, deployerJid: DEPLOYER }), true)
  const result = await deliverSessionId({
    socket, message, jid: GROUP, deployerJid: DEPLOYER, exportSessionBundle: () => 'SECRET-SESSION-ID'
  })
  assert.equal(result.ok, true)
  const groupMessages = socket.sent.filter((m) => m.jid === GROUP)
  assert.equal(groupMessages.length, 1)
  assert.ok(!JSON.stringify(groupMessages).includes('SECRET-SESSION-ID'))
  assert.ok(socket.sent.some((m) => m.jid === DEPLOYER && m.content.text === 'SECRET-SESSION-ID'))
})

test('non-deployer (incl. built-in owner) is refused and never receives the SESSION_ID', async () => {
  for (const sender of ['263778817765@s.whatsapp.net', '254711111111@s.whatsapp.net']) {
    const socket = fakeSocket()
    const message = { key: { fromMe: false, remoteJid: GROUP, participant: sender } }
    const result = await deliverSessionId({
      socket, message, jid: GROUP, deployerJid: DEPLOYER, exportSessionBundle: () => 'SECRET-SESSION-ID'
    })
    assert.equal(result.ok, false)
    assert.equal(result.reason, 'not-deployer')
    assert.ok(!JSON.stringify(socket.sent).includes('SECRET-SESSION-ID'))
    assert.match(socket.sent[0].content.text, /Only the deployer/)
  }
})

test('missing session bundle is handled gracefully in DM', async () => {
  const socket = fakeSocket()
  const message = { key: { fromMe: true, remoteJid: DEPLOYER } }
  const result = await deliverSessionId({
    socket, message, jid: DEPLOYER, deployerJid: DEPLOYER, exportSessionBundle: () => null
  })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'no-session')
  assert.match(socket.sent[0].content.text, /No saved WhatsApp session/)
})
