'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {
  resolveOwnJid, replyJidForMessage, lidPnPairs, baymaxDefaultsMigration, sendWithRetry
} = require('../src/lib/dm-reliability')
const { isDeployerRequest, deployerDmJid, deliverSessionId } = require('../src/lib/get-session')

const indexSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8')

test('deployer JID: LID user id never becomes a fake phone number', () => {
  assert.equal(resolveOwnJid({ user: { id: '79818292986081@lid' } }), '79818292986081@lid')
  assert.equal(
    resolveOwnJid({ user: { id: '79818292986081@lid', lid: '79818292986081@lid' }, pnForJid: () => '263778817765@s.whatsapp.net' }),
    '263778817765@s.whatsapp.net')
  assert.equal(resolveOwnJid({ user: { id: '263778817765:4@s.whatsapp.net', lid: '79818292986081@lid' } }),
    '263778817765@s.whatsapp.net')
  assert.equal(resolveOwnJid({ user: { id: '79818292986081@lid', phoneNumber: '263778817765@s.whatsapp.net' } }),
    '263778817765@s.whatsapp.net')
  assert.equal(resolveOwnJid({}), '')
})

test('LID DM replies resolve to phone-number JID, else stay on LID', () => {
  const lidMsg = { key: { remoteJid: '111222333@lid', remoteJidAlt: '254700000001@s.whatsapp.net' } }
  assert.equal(replyJidForMessage(lidMsg), '254700000001@s.whatsapp.net')
  assert.equal(replyJidForMessage({ key: { remoteJid: '111222333@lid', senderPn: '254700000002@s.whatsapp.net' } }),
    '254700000002@s.whatsapp.net')
  assert.equal(replyJidForMessage({ key: { remoteJid: '111222333@lid' } }, () => '254700000003@s.whatsapp.net'),
    '254700000003@s.whatsapp.net')
  assert.equal(replyJidForMessage({ key: { remoteJid: '111222333@lid' } }), '111222333@lid')
  assert.equal(replyJidForMessage({ key: { remoteJid: '254700000001:2@s.whatsapp.net' } }), '254700000001@s.whatsapp.net')
  assert.equal(replyJidForMessage({ key: { remoteJid: '120363434540625499@g.us' } }), '120363434540625499@g.us')
})

test('lid/pn pairs are learned from alt fields', () => {
  const pairs = lidPnPairs({ key: { remoteJid: '111@lid', remoteJidAlt: '254700000001@s.whatsapp.net', participant: '222@lid', participantPn: '254700000002@s.whatsapp.net' } })
  assert.deepEqual(pairs.sort(), [['111@lid', '254700000001@s.whatsapp.net'], ['222@lid', '254700000002@s.whatsapp.net']].sort())
})

test('one-time migration resets copied private/anti-DM defaults only once', () => {
  const m = baymaxDefaultsMigration(
    { botMode: 'private', prefix: '.' },
    { antiDm: true, maintenance: { enabled: true, reason: 'x' }, cooldownSeconds: 30, bannedUsers: {} })
  assert.equal(m.changed, true)
  assert.equal(m.settings.botMode, 'public')
  assert.equal(m.settings.prefix, '.')
  assert.equal(m.access.antiDm, false)
  assert.equal(m.access.maintenance.enabled, false)
  assert.equal(m.access.cooldownSeconds, 0)
  // Owner re-enabling later is respected (marker present).
  assert.equal(baymaxDefaultsMigration(m.settings, { antiDm: true }), null)
  const fresh = baymaxDefaultsMigration({}, {})
  assert.equal(fresh.settings.botMode, 'public')
  assert.equal(fresh.access.antiDm, false)
})

test('startup send retries until success and reports failure honestly', async () => {
  let calls = 0
  const ok = await sendWithRetry(async () => {
    calls += 1
    if (calls < 3) throw new Error('not ready')
    return '263778817765@s.whatsapp.net'
  }, { attempts: 5, baseDelayMs: 1, sleep: async () => {} })
  assert.deepEqual([ok.ok, ok.attempt, ok.result], [true, 3, '263778817765@s.whatsapp.net'])

  const fail = await sendWithRetry(async () => { throw new Error('down') },
    { attempts: 3, baseDelayMs: 1, sleep: async () => {} })
  assert.equal(fail.ok, false)
  assert.equal(fail.attempt, 3)
})

test('get-session deployer check works for LID own id and self-DM', async () => {
  const socket = { user: { id: '79818292986081@lid', lid: '79818292986081@lid' } }
  assert.equal(deployerDmJid({ socket, deployerJid: '79818292986081@lid' }), '79818292986081@lid')
  // Button tap from own account (fromMe) and LID-addressed self chat.
  assert.equal(isDeployerRequest({ socket, message: { key: { fromMe: true, remoteJid: '79818292986081@lid' } }, jid: '79818292986081@lid', deployerJid: '79818292986081@lid' }), true)
  assert.equal(isDeployerRequest({ socket, message: { key: { remoteJid: '79818292986081@lid' } }, jid: '79818292986081@lid', deployerJid: '79818292986081@lid' }), true)
  assert.equal(isDeployerRequest({ socket, message: { key: { remoteJid: '999@lid' } }, jid: '999@lid', deployerJid: '79818292986081@lid' }), false)

  const sent = []
  const fake = { user: socket.user, sendMessage: async (jid, content) => { sent.push([jid, content.text]); return {} } }
  const result = await deliverSessionId({
    socket: fake,
    message: { key: { fromMe: true, remoteJid: '79818292986081@lid' } },
    jid: '79818292986081@lid',
    deployerJid: '79818292986081@lid',
    exportSessionBundle: () => 'SECRET-ID'
  })
  assert.equal(result.ok, true)
  assert.ok(sent.every(([jid]) => jid === '79818292986081@lid'))
  assert.ok(sent.some(([, text]) => text === 'SECRET-ID'))
})

test('index wires DM reply JID, blocked logs, dmtest and startup retry', () => {
  assert.ok(indexSource.includes('replyJidForMessage(message, pnForJid)'))
  assert.ok(indexSource.includes('[DM] Blocked'))
  assert.ok(indexSource.includes("case 'dmtest':"))
  assert.ok(indexSource.includes('[STARTUP] YOUR BAYMAX IS ALIVE notice sent'))
  assert.ok(indexSource.includes('startupNoticeSent = true'))
  // Marked sent only inside the success branch, after sendWithRetry.
  assert.ok(indexSource.indexOf('sendWithRetry') < indexSource.indexOf('startupNoticeSent = true'))
  assert.ok(indexSource.includes('baymaxDefaultsMigration(loadSettings(), loadAccessState())'))
  assert.ok(indexSource.includes('resolveOwnJid({ user: socket?.user, botJid, pnForJid })'))
})

test('resolveReplyJid: participantAlt, learned, own-account and signal mapping to PN', async () => {
  const { resolveReplyJid, messageForReply } = require('../src/lib/dm-reliability')
  assert.deepEqual(
    await resolveReplyJid({ key: { remoteJid: '79818292986081@lid', participantAlt: '254700000010@s.whatsapp.net' } }),
    { jid: '254700000010@s.whatsapp.net', source: 'participantAlt' })
  assert.deepEqual(
    await resolveReplyJid({ key: { remoteJid: '111@lid' } }, { pnForJid: () => '254700000011@s.whatsapp.net' }),
    { jid: '254700000011@s.whatsapp.net', source: 'learned-map' })
  // Self-chat: linked account addressed by its own LID -> own PN inbox.
  assert.deepEqual(
    await resolveReplyJid({ key: { remoteJid: '79818292986081@lid' } },
      { socket: { user: { id: '254700000012@s.whatsapp.net', lid: '79818292986081@lid' } }, ownJid: '254700000012@s.whatsapp.net' }),
    { jid: '254700000012@s.whatsapp.net', source: 'own-account' })
  assert.deepEqual(
    await resolveReplyJid({ key: { remoteJid: '222@lid' } },
      { socket: { signalRepository: { lidMapping: { getPNForLID: async () => '254700000013@s.whatsapp.net' } } } }),
    { jid: '254700000013@s.whatsapp.net', source: 'signal-repository' })
  assert.deepEqual(await resolveReplyJid({ key: { remoteJid: '333@lid' } }),
    { jid: '333@lid', source: 'lid-fallback' })
  // Quoted key rewritten into the PN chat; group quote untouched.
  const msg = { key: { id: 'q', remoteJid: '79818292986081@lid', participant: '79818292986081@lid' }, message: { conversation: '.menu' } }
  const adjusted = messageForReply(msg, '254700000010@s.whatsapp.net')
  assert.equal(adjusted.key.remoteJid, '254700000010@s.whatsapp.net')
  assert.equal(adjusted.key.participant, '254700000010@s.whatsapp.net')
  assert.equal(adjusted.key.remoteJidAlt, '79818292986081@lid')
  const group = { key: { id: 'g', remoteJid: '120363000000000000@g.us' } }
  assert.equal(messageForReply(group, '120363000000000000@g.us'), group)
  assert.ok(indexSource.includes('[DM] LID reply mapping lid='))
  assert.ok(indexSource.includes('resolveReplyJid(message, { pnForJid, socket, ownJid: deployerJid() })'))
})
