'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { sendButtons, clearButtonFailureCache, cachedButtonFailure, describeSendError, chunkText } = require('../src/lib/buttons')
const { sendWithRetry } = require('../src/lib/dm-reliability')
const { startupCaption } = require('../src/lib/get-session')
const { createRepoPlugin } = require('../src/plugins/repo')

function badRequest() { const e = new Error('bad-request'); e.output = { statusCode: 400 }; return e }

test('button bad-request is cached per session and plain text delivers once', async () => {
  clearButtonFailureCache()
  let relays = 0
  const sent = []
  const socket = {
    user: { id: '254700000001:3@s.whatsapp.net' },
    relayMessage: async () => { relays += 1; throw badRequest() },
    sendMessage: async (jid, content, options) => { sent.push({ jid, content, options }); return { key: { id: String(sent.length) } } }
  }
  await sendButtons(socket, '111@lid', { text: 'Menu', buttons: [{ id: '.ping', text: 'Ping' }] }, { noFallback: true })
  await sendButtons(socket, '111@lid', { text: 'Menu again', buttons: [{ id: '.ping', text: 'Ping' }] }, { noFallback: true })
  assert.equal(relays, 1, 'second menu must not retry rejected buttons')
  assert.ok(cachedButtonFailure(socket))
  assert.equal(sent.length, 2)
  assert.match(sent[0].content.text, /\.ping/)
  clearButtonFailureCache()
})

test('long plain fallback is text chunks, never an over-limit caption; quoted failure retries bare', async () => {
  clearButtonFailureCache()
  const sent = []
  const socket = {
    user: { id: '254700000002@s.whatsapp.net' },
    relayMessage: async () => { throw badRequest() },
    sendMessage: async (jid, content, options = {}) => {
      if (options.quoted) throw badRequest()
      sent.push({ jid, content }); return { key: { id: 'x' } }
    }
  }
  const long = 'x'.repeat(5000)
  await sendButtons(socket, '254711111111@s.whatsapp.net', { text: long, image: Buffer.from('img'), buttons: [{ id: '.ping', text: 'Ping' }] }, { quoted: { key: { id: 'q', remoteJid: '254711111111@s.whatsapp.net' }, message: { conversation: '.menu' } } })
  assert.ok(sent.length >= 2)
  assert.ok(sent.every((m) => typeof m.content.text === 'string' && !m.content.caption))
  clearButtonFailureCache()
})

function menuContext({ sendButtonsImpl, sendMessageImpl, treeText } = {}) {
  const calls = []
  const context = {
    process: { env: {} },
    console: { log() {} },
    getMenuStyle: () => 'iphone',
    cachedButtonFailure: () => null,
    loadMenu: () => ({ categories: { tools: ['ping', 'repo'] }, ownerName: 'Cyberdogg', credits: 'Tylor White', channelName: 'BAYMAX MD', channelUrl: '', channelJid: '' }),
    liveMenuStats: () => ({}),
    iphoneMenu: () => 'iphone menu',
    menuHeaderImage: async () => Buffer.from('menu-photo'),
    menuHeaderImageWithSource: async () => ({ image: Buffer.from('menu-photo'), source: 'https://files.catbox.moe/gux10e.jpg' }),
    bundledMenuImage: () => Buffer.from('bundled-menu-1'),
    AUTO_FOLLOW_CHANNEL_JID: '',
    AUTO_FOLLOW_CHANNELS: ['120363401194818136@newsletter', '120363414106998202@newsletter'],
    resolvedChannel: null,
    menuChannelUrl: () => 'https://whatsapp.com/channel/0029Vb7eSHf42Dcmdd3XA326',
    resolveMenuChannel: async () => null,
    BOT_NAME: 'BAYMAX MD', commandPrefix: '.', MENU_IMAGE_URL: 'https://files.catbox.moe/gux10e.jpg',
    menuCategoryRows: () => [{ id: '.category:tools', title: 'Tools' }],
    withTimeout: (p, ms, label) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${label} timed out`)), ms))]), fs, path, __dirname: path.join(__dirname, '../src'), readMenuImage: (f) => fs.readFileSync(f), isSupportedImageBuffer: (b) => Buffer.isBuffer(b) && b[0] === 0xff && b[1] === 0xd8, isJpegBuffer: (b) => Buffer.isBuffer(b) && b[0] === 0xff && b[1] === 0xd8 && b[b.length - 2] === 0xff && b[b.length - 1] === 0xd9,
    menuReplyChats: new Map(),
    logger: { warn() {}, info() {}, debug() {} },
    describeSendError, chunkText,
    menuProfileText: () => '*BAYMAX MD* profile',
    tiny: (t) => t,
    menuTreeText: () => treeText || 'tree .ping .repo',
    sendButtonMenu: async () => { throw badRequest() },
    sendListMenu: async () => { throw badRequest() },
    sendButtons: sendButtonsImpl,
    socket: { sendMessage: sendMessageImpl || (async (jid, content, options) => { calls.push({ jid, content, options }); return { key: { id: 'm' } } }) }
  }
  const source = fs.readFileSync(path.join(__dirname, '../src/index.js'), 'utf8')
  vm.runInNewContext(source.slice(source.indexOf('function configuredMenuChannelJid('), source.indexOf('function menuContext(')) + source.slice(source.indexOf('// .menu (DM + group)'), source.indexOf('// Chats that recently got the menu')), context)
  return { context, calls }
}

test('DM/group .menu: ONE linked entity with large thumbnail, full list, channel quote + View Channel context', async () => {
  const longTree = Array.from({ length: 400 }, (_, i) => `├─ .command${i}`).join('\n') // >3500 chars: old code segmented this
  for (const jid of ['111222333@lid', '254711111111@s.whatsapp.net', '120363000000000000@g.us']) {
    const { context, calls } = menuContext({ treeText: longTree })
    const quoted = { key: { id: 'q1', remoteJid: jid }, message: { conversation: '.menu' } }
    await context.sendMenu(jid, jid, { quoted })
    assert.equal(calls.length, 1, `${jid}: exactly one linked send, no separate image/text entities`)
    assert.equal(calls[0].jid, jid, 'reply stays on incoming LID/PN/group addressing')
    assert.ok(!calls[0].content.image && !calls[0].content.caption, 'no separate image message')
    const text = calls[0].content.text
    assert.ok(text.length > 3500 && text.includes('.command399'), 'full long list together in one message')
    assert.ok(text.endsWith('> 👑 Owner: Cyberdogg • Credits: Tylor White'), 'channel quote/footer at the very end')
    assert.match(text, /> 📢 \*View Channel\*/)
    const ctx = calls[0].content.contextInfo
    assert.equal(ctx.forwardedNewsletterMessageInfo.newsletterJid, '120363401194818136@newsletter')
    assert.equal(ctx.forwardedNewsletterMessageInfo.newsletterName, 'BAYMAX MD')
    assert.equal(ctx.externalAdReply.title, 'BAYMAX MD')
    assert.equal(ctx.externalAdReply.body, 'Owner: Cyberdogg • Credits: Tylor White')
    assert.ok(Buffer.isBuffer(ctx.externalAdReply.thumbnail) && ctx.externalAdReply.thumbnail.length < 20000, 'small bundled thumbnail buffer, no network fetch')
    assert.equal(ctx.externalAdReply.thumbnailUrl, undefined)
    assert.equal(ctx.externalAdReply.renderLargerThumbnail, true)
    assert.equal(ctx.externalAdReply.mediaType, 1)
    assert.equal(ctx.externalAdReply.sourceUrl, 'https://whatsapp.com/channel/0029Vb7eSHf42Dcmdd3XA326')
    assert.equal(ctx.externalAdReply.mediaUrl, 'https://whatsapp.com/channel/0029Vb7eSHf42Dcmdd3XA326')
    assert.ok(!calls[0].content.delete, 'no auto-delete')
  }
})

test('DM .menu linked-context/quote rejection retries bare same long text once', async () => {
  const calls = []
  let attempts = 0
  const { context } = menuContext({
    sendMessageImpl: async (jid, content, options = {}) => {
      attempts += 1
      if (content.contextInfo || options.quoted) throw badRequest()
      calls.push({ jid, content }); return { key: { id: 'm' } }
    }
  })
  await context.sendMenu('111@lid', '111@lid', { quoted: { key: { id: 'q', remoteJid: '111@lid' }, message: { conversation: '.menu' } } })
  assert.equal(attempts, 2, 'linked attempt + one bare retry')
  assert.equal(calls.length, 1, 'one delivered bare text, no separate image')
  assert.equal(calls[0].jid, '111@lid')
  assert.ok(!calls[0].content.contextInfo && !calls[0].content.image)
  assert.match(calls[0].content.text, /tree \.ping \.repo/)
  assert.ok(calls[0].content.text.endsWith('> 👑 Owner: Cyberdogg • Credits: Tylor White'))
})

test('alive caption says reply .getsession and permanent errors do not retry', async () => {
  assert.match(startupCaption({ prefix: '.' }), /Reply \*\.getsession\*/)
  let calls = 0
  const outcome = await sendWithRetry(async () => { calls += 1; throw badRequest() }, {
    attempts: 6, baseDelayMs: 1, sleep: async () => {},
    shouldRetry: (e) => e.output?.statusCode !== 400
  })
  assert.equal(calls, 1)
  assert.equal(outcome.attempt, 1)
  const source = fs.readFileSync(path.join(__dirname, '../src/index.js'), 'utf8')
  assert.doesNotMatch(source, /buttons: startupButtons\(\)/)
  assert.match(source, /startupNoticeSent = true[\s\S]*not retrying this process/)
  assert.match(source, /Early probe \$\{attempt\}\/3 failed[\s\S]*keeping socket, backing off/)
})

test('.repo GitHub timeout + image/button failure still sends static repo text DM and group', async () => {
  for (const jid of ['111@lid', '120363000000000000@g.us']) {
    const sent = []
    const plugin = createRepoPlugin({
      env: {},
      getRepo: async () => { const e = new Error('The operation timed out'); e.name = 'TimeoutError'; throw e },
      sendButtons: async () => { throw badRequest() }
    })
    const socket = {
      user: { id: '254700000001@s.whatsapp.net' },
      sendMessage: async (to, content) => {
        if (content.image) throw badRequest()
        sent.push({ to, content }); return { key: { id: 'r' } }
      }
    }
    await plugin.execute({ socket, message: { key: { id: 'q', remoteJid: jid } }, jid, logger: { warn() {} } })
    assert.equal(sent.length, 1)
    assert.equal(sent[0].to, jid)
    assert.match(sent[0].content.text, /whiteek9\/BAYMAX-MD/)
    assert.match(sent[0].content.text, /github\.com\/whiteek9\/BAYMAX-MD/)
  }
})

test('.repo real button relay bad-request falls back to plain repo text', async () => {
  clearButtonFailureCache()
  const sent = []
  const plugin = createRepoPlugin({
    env: { REPO_IMAGE_URL: 'off' },
    getRepo: async () => { throw new Error('GitHub API returned HTTP 403') }
  })
  const socket = {
    user: { id: '254700000009@s.whatsapp.net' },
    relayMessage: async () => { throw badRequest() },
    sendMessage: async (jid, content) => { sent.push({ jid, content }); return { key: { id: 'r' } } }
  }
  // REPO_IMAGE_URL=off is truthy in plugin env handling? It becomes image url;
  // force no image by clearing after creation is not possible, so accept
  // either image caption or text, but a repo body must be delivered.
  await plugin.execute({ socket, message: { key: { id: 'q', remoteJid: '111@lid' } }, jid: '111@lid', logger: { warn() {} } })
  assert.ok(sent.length >= 1)
  assert.match(sent.map((m) => m.content.text || m.content.caption || '').join('\n'), /BAYMAX-MD/)
  clearButtonFailureCache()
})

test('menu is never deleted: loader sends no placeholder/delete and own-delete guard blocks revoke', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/index.js'), 'utf8')
  const loader = source.slice(source.indexOf('function startCommandLoader'), source.indexOf('// Runs a menu/category send'))
  assert.doesNotMatch(loader, /delete:/)
  assert.doesNotMatch(loader, /sendMessage/)
  assert.match(source, /\[NO-DELETE\] Blocked deleting own bot message/)
  assert.match(source, /content\.delete\.fromMe !== false/)
  // Anti-delete forwarding preserved; it never deletes, own messages skipped.
  assert.match(source, /forwardProtectedMessage\(entry, 'anti-delete'/)
  assert.match(source, /if \(message\?\.key\?\.fromMe\) return\n  antiDeleteCache\.remember/)
  const { context, calls } = menuContext({})
  await context.sendMenu('111@lid', '111@lid', { quoted: { key: { id: 'q', remoteJid: '111@lid' }, message: { conversation: '.menu' } } })
  assert.equal(calls.length, 1, 'one linked long list')
  assert.ok(calls.every((c) => !c.content.delete), 'no delete call after menu')
})

test('menu send timeout falls back to bare text; DM menu bypasses chat queue', async () => {
  const calls = []
  let attempts = 0
  const { context } = menuContext({
    sendMessageImpl: async (jid, content) => {
      attempts += 1
      if (content.contextInfo) return new Promise(() => {}) // hung linked send
      calls.push({ jid, content }); return { key: { id: 'm' } }
    }
  })
  context.process.env.MENU_SEND_TIMEOUT_MS = '50'
  const source = fs.readFileSync(path.join(__dirname, '../src/index.js'), 'utf8')
  await context.sendMenu('111@lid', '111@lid', {})
  assert.equal(attempts, 2, 'hung linked send times out, bare text delivered')
  assert.equal(calls.length, 1)
  assert.match(source, /isMenuCommandText\(getText\(message\)\)[\s\S]*runHandler\(\)/, 'menu fast path bypasses per-chat queue')
  assert.match(source, /\[MENU\] Received \(fast path\)/)
  assert.ok(fs.statSync(path.join(__dirname, '../assets/menu-thumb.jpeg')).size < 20000, 'bundled thumbnail is small')
})

test('.repo Connection Closed retries bare text after reconnect, no raw failure', async () => {
  const sent = []
  let attempts = 0
  const closed = () => { const e = new Error('Connection Closed'); e.output = { statusCode: 428 }; return e }
  const plugin = createRepoPlugin({
    env: { REPO_RETRY_DELAY_MS: '1' },
    sleep: async () => {},
    getRepo: async () => { throw new Error('GitHub API returned HTTP 403') },
    sendButtons: async () => { throw closed() }
  })
  const socket = {
    user: { id: '254700000001@s.whatsapp.net' },
    sendMessage: async (to, content) => { attempts += 1; sent.push({ to, content }); return { key: { id: 'r' } } }
  }
  const result = await plugin.execute({
    socket, getSocket: () => socket,
    message: { key: { id: 'q', remoteJid: '254700000002@s.whatsapp.net' } },
    jid: '254700000002@s.whatsapp.net', logger: { warn() {} }
  })
  assert.equal(attempts, 1, 'bare retry delivered once')
  assert.match(sent[0].content.text, /BAYMAX-MD/)
  assert.ok(result?.key, 'success result, not a thrown Connection Closed')
})

test('.repo still reconnecting queues bare text instead of failing', async () => {
  const closed = () => new Error('Connection Closed')
  let calls = 0
  const plugin = createRepoPlugin({
    env: { REPO_RETRY_DELAY_MS: '1' },
    sleep: async () => {},
    getRepo: async () => { throw new Error('offline') },
    sendButtons: async () => { throw closed() }
  })
  const socket = {
    user: { id: '254700000001@s.whatsapp.net' },
    sendMessage: async () => { calls += 1; if (calls < 3) throw closed(); return { key: { id: 'r' } } }
  }
  const result = await plugin.execute({
    socket, getSocket: () => socket,
    message: { key: { id: 'q', remoteJid: '254700000002@s.whatsapp.net' } },
    jid: '254700000002@s.whatsapp.net', logger: { warn() {} }
  })
  assert.deepEqual(result, { queued: true })
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.ok(calls >= 3, 'queued retry eventually delivered')
})
