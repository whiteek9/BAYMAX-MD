'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const hashes = ["37202ed4d60ee0c325e9a2d5f5eaf955d49ca128f0f00db1a793973a185a6ee1", "7e496cc65c38d29a8921b7eb0190840724568585d8aa303600020cedad52e888", "96393eb19554cbc874e6b47b82eb8f75ca3b04afac7fe076c50715b5547de45b", "96393eb19554cbc874e6b47b82eb8f75ca3b04afac7fe076c50715b5547de45b"]
test('default menu contains the exact four downloaded user photos in screenshot order', () => {
  const menu = require('../MENU')
  assert.equal(menu.menuLocalMedia.length, 4)
  for (const [i, name] of menu.menuLocalMedia.entries()) {
    const photo = fs.readFileSync(path.join(__dirname, '../assets', name))
    assert.equal(createHash('sha256').update(photo).digest('hex'), hashes[i])
  }
  for (const name of ['menu-local.jpeg', 'menu-fallback.jpeg', 'menu-quote.jpeg', 'menu-quote-thumb.jpeg'])
    assert.equal(createHash('sha256').update(fs.readFileSync(path.join(__dirname, '../assets', name))).digest('hex'), hashes[0])
})
