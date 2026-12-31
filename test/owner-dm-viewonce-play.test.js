'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8')
const play = fs.readFileSync(path.join(__dirname, '..', 'src', 'lib', 'play-engine.js'), 'utf8')

test('owner DM: anti handlers guarded and owner exempt, ping/menu fallbacks', () => {
  assert.match(src, /!ownerOrSudo && await enforceAntiLinks/)
  assert.match(src, /Ping card failed/)
  assert.match(src, /Menu failed; bare text fallback/)
  assert.match(src, /CAPTION_LIMIT|slice\(0, 1000\)/)
})
test('view-once auto-saves by default incl status to owners', () => {
  assert.match(src, /ANTI_VIEW_ONCE \|\| 'true'/)
  assert.doesNotMatch(src, /fromMe \|\| jid === 'status@broadcast'\) return\n  if \(!isAntiViewOnceEnabled/)
  assert.match(src, /forwardViewOnceToOwner\(message, queueKey\)/)
  assert.match(src, /viewOnceRecipientJids/)
})
test('play races sources, caches, no hardcoded apikey', () => {
  assert.match(play, /Promise\.any\(racers\)/)
  assert.match(play, /playCache/)
  assert.doesNotMatch(play, /apikey=/)
  const { sniffAudio, bestAudioLink } = require('../src/lib/play-engine')
  assert.equal(sniffAudio(Buffer.concat([Buffer.from('ID3'), Buffer.alloc(20)])), 'audio/mpeg')
  assert.match(bestAudioLink({ result: { download: 'https://x.test/song.mp3' } }), /song\.mp3/)
})
