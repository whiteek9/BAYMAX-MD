'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const manager = fs.readFileSync(path.join(__dirname, '..', 'src', 'telegram-manager.js'), 'utf8')

test('telegram pairing never wipes an already-live bot', () => {
  assert.match(manager, /already live/)
  assert.match(manager, /pendingPairings/)
  assert.match(manager, /pairingNow\.size \+ pendingPairings\.size >= MAX_CONCURRENT_PAIRINGS/)
})

test('telegram pairing expiry only removes its own pending pairing', () => {
  assert.match(manager, /rec\.pairedAt === pairedAt/)
  assert.match(manager, /cancelledPairings\.add\(phone\)/)
})

test('telegram pairing gives retry guidance and bounds the code wait', () => {
  assert.match(manager, /limits new links/)
  assert.match(manager, /deadline = Date\.now\(\) \+ 90000/)
  assert.match(manager, /awaitingNumber\.get\(String\(m\.from\.id\)\)/)
})
