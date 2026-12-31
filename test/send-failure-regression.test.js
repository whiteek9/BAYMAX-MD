'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { isJpegBuffer, isSupportedImageBuffer, fetchValidatedImage } = require('../src/lib/menu-image')
const { sendFailureAction } = require('../src/lib/stability')

const indexSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8')

test('send-failure path uses consecutiveSendFailures (no ReferenceError shorthand)', () => {
  assert.doesNotMatch(indexSource, /sendFailureAction\(\{\s*consecutiveFailures,/)
  assert.match(indexSource, /consecutiveFailures: consecutiveSendFailures/)
  // The action itself still forces reconnect at threshold.
  assert.equal(sendFailureAction({ consecutiveFailures: 5 }), 'force-reconnect')
})

test('image validation accepts JPEG/PNG/WebP/GIF and rejects HTML/AVIF junk', () => {
  assert.equal(isSupportedImageBuffer(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0xff, 0xd9])), true)
  // Truncated JPEG (no EOI) must be rejected: Sharp/WhatsApp 500 on it.
  assert.equal(isJpegBuffer(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])), false)
  assert.equal(isSupportedImageBuffer(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])), false)
  assert.equal(isSupportedImageBuffer(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(4), Buffer.from('IEND'), Buffer.alloc(4)])), true)
  assert.equal(isSupportedImageBuffer(Buffer.from('RIFF\x08\x00\x00\x00WEBPVP8 ')), true)
  assert.equal(isSupportedImageBuffer(Buffer.from('GIF89a12345;')), true)
  assert.equal(isSupportedImageBuffer(Buffer.from('<html>not an image</html>')), false)
  assert.equal(isSupportedImageBuffer(Buffer.from('....ftypavif....')), false)
  assert.equal(isSupportedImageBuffer(null), false)
})

test('fetchValidatedImage rejects unsupported remote image', async () => {
  const fetchImpl = async () => ({ ok: true, arrayBuffer: async () => Buffer.from('<html>oops</html>') })
  await assert.rejects(() => fetchValidatedImage('https://example.com/x.jpeg', { fetchImpl }), /Unsupported image format/)
  const okFetch = async () => ({ ok: true, arrayBuffer: async () => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0xff, 0xd9]) })
  assert.equal(isSupportedImageBuffer(await fetchValidatedImage('https://example.com/x.jpg', { fetchImpl: okFetch })), true)
})

test('startup notice and menu header validate images with text/local fallback', () => {
  assert.match(indexSource, /Alive image failed[\s\S]*sending text once/)
  // Alive image is bundled validated JPEG only — no remote fetch, no 500 loop.
  assert.doesNotMatch(indexSource, /startupImageUrl\(\)/)
  assert.match(indexSource, /Bundled validated JPEG only/)
  assert.match(indexSource, /isJpegBuffer\(buffer\)/)
  assert.match(indexSource, /isSupportedImageBuffer\(custom\)/)
})

test('bundled alive and menu thumbnail assets are valid JPEGs', () => {
  for (const name of ['startup.jpeg', 'menu-thumb.jpeg', 'menu-1.jpeg']) {
    const buffer = fs.readFileSync(path.join(__dirname, '..', 'assets', name))
    assert.equal(isJpegBuffer(buffer), true, name)
    assert.ok(buffer.length > 1000, name)
  }
})

test('socket timeouts and early half-open probe are wired', () => {
  assert.match(indexSource, /defaultQueryTimeoutMs: Number\(process\.env\.DEFAULT_QUERY_TIMEOUT_MS \|\| 60000\)/)
  assert.match(indexSource, /connectTimeoutMs: Number\(process\.env\.CONNECT_TIMEOUT_MS \|\| 60000\)/)
  assert.match(indexSource, /EARLY_PROBE_AFTER_MS/)
  assert.match(indexSource, /half-initialised connection/)
})
