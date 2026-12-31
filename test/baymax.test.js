'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { parseOwnerNumbers, ownerNumbers, isOwner, isOwnerNumber } = require('../src/lib/owner')
const { parseTargetList, followChannels, joinGroups } = require('../src/lib/connection-automation')
const { resolveRepo } = require('../src/lib/repo-info')

test('multi-owner parsing and built-in BAYMAX owner', () => {
  assert.deepEqual(parseOwnerNumbers('+263 77 881 7765, 254700000000'), ['263778817765', '254700000000'])
  assert.ok(ownerNumbers('').includes('263778817765'))
  assert.ok(isOwnerNumber('263778817765@s.whatsapp.net', ''))
  assert.ok(isOwner({ key: { participant: '263778817765@s.whatsapp.net', remoteJid: '1@g.us' } }, '1@g.us', ''))
  assert.ok(isOwner({ key: { participant: '999@lid', participantPn: '263778817765@s.whatsapp.net', remoteJid: '1@g.us' } }, '1@g.us', ''))
  assert.ok(!isOwner({ key: { participant: '254700000001@s.whatsapp.net', remoteJid: '1@g.us' } }, '1@g.us', ''))
})

test('repo defaults to BAYMAX-MD', () => {
  assert.equal(resolveRepo({}).url, 'https://github.com/whiteek9/BAYMAX-MD')
})

test('auto-follow channels staggered and failure tolerant', async () => {
  const followed = []
  const socket = { newsletterFollow: async (jid) => { followed.push(jid); if (jid.startsWith('120363414')) throw new Error('nope') } }
  const results = await followChannels(socket, '120363401194818136@newsletter,120363414106998202@newsletter', { delayMs: 1 })
  assert.deepEqual(followed, ['120363401194818136@newsletter', '120363414106998202@newsletter'])
  assert.equal(results[0].ok, true)
  assert.equal(results[1].ok, false)
})

test('groups: JID membership verified, invite joined, needsInvite flagged', async () => {
  const socket = {
    groupFetchAllParticipating: async () => ({ '120363432662603069@g.us': {} }),
    groupGetInviteInfo: async () => ({ id: '120363434540625499@g.us' }),
    groupAcceptInvite: async () => '120363434540625499@g.us'
  }
  const results = await joinGroups(socket, ['120363432662603069@g.us', '120363434540625499@g.us', 'https://chat.whatsapp.com/AbCdEfGh'], { delayMs: 1 })
  assert.equal(results[0].alreadyJoined, true)
  assert.equal(results[1].needsInvite, true)
  assert.equal(results[2].ok, true)
  assert.deepEqual(parseTargetList('a,b c'), ['a', 'b', 'c'])
})

test('BAYMAX branding and menu images wired', () => {
  const menu = require('../MENU.js')
  assert.equal(menu.heading, 'BAYMAX MD')
  assert.equal(menu.ownerName, 'Cyberdogg')
  assert.equal(menu.credits, 'Tylor White')
  assert.deepEqual(menu.menuMedia, [
    'https://files.catbox.moe/gux10e.jpg',
    'https://files.catbox.moe/jtiunz.jpg',
    'https://files.catbox.moe/5b4ibi.jpeg',
    'https://files.catbox.moe/7dkmsv.jpg',
    'https://files.catbox.moe/wwma5d.jpg'
  ])
  const idx = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8')
  assert.match(idx, /120363414106998202@newsletter/)
  assert.match(idx, /120363434540625499@g\.us/)
  assert.match(idx, /BOT_NAME = process\.env\.BOT_NAME \|\| 'BAYMAX MD'/)
})

test('.owner shows Cyberdogg with Tylor White credits and named contacts', async () => {
  const owner = require('../src/plugins/owner')
  assert.equal(owner.contactDisplayName('263778817765', 0, {}), 'Cyberdogg')
  assert.equal(owner.contactDisplayName('254748840328', 2, {}), 'Tylor White')
  assert.equal(owner.contactDisplayName('93768814785', 1, {}), 'BAYMAX MD Owner 2')
  const sent = []
  const socket = { sendMessage: async (jid, content) => { sent.push(content); return {} } }
  await owner.execute({ socket, jid: '1@s.whatsapp.net', config: { ownerNumber: '263778817765' }, message: { key: {} } })
  assert.match(sent[0].text, /\*Owner:\* Cyberdogg/)
  assert.match(sent[0].text, /Credits:\* Tylor White/)
  assert.equal(sent[1].contacts.displayName, 'Cyberdogg')
  assert.match(sent[1].contacts.contacts[0].vcard, /FN:Cyberdogg/)
})
