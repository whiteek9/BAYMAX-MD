'use strict'

// Baileys/Sharp throw "Input file contains unsupported image format" when a
// remote menu/startup image URL returns HTML, AVIF, or anything that is not a
// real JPEG/PNG/WebP/GIF. Validate magic bytes before handing bytes to Baileys
// so callers can fall back to the bundled picture or plain text instead.
// Strict JPEG check: SOI + marker at the head AND EOI (FF D9) at the tail.
// A truncated/corrupt JPEG passes a head-only magic check, then Baileys'
// Sharp thumbnail step throws "unsupported image format" / WhatsApp 500s.
function isJpegBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return false
  if (buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[2] !== 0xff) return false
  let end = buffer.length
  while (end > 0 && (buffer[end - 1] === 0x0a || buffer[end - 1] === 0x0d || buffer[end - 1] === 0x00)) end -= 1
  return end >= 2 && buffer[end - 2] === 0xff && buffer[end - 1] === 0xd9
}

function isSupportedImageBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return false
  if (isJpegBuffer(buffer)) return true
  // PNG signature + IEND chunk at the tail
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) &&
      buffer.subarray(buffer.length - 8, buffer.length - 4).toString('ascii') === 'IEND') return true
  // GIF header + trailer byte
  const head = buffer.subarray(0, 6).toString('ascii')
  if ((head === 'GIF87a' || head === 'GIF89a') && buffer[buffer.length - 1] === 0x3b) return true
  // WebP: RIFF....WEBP with a RIFF size matching the buffer
  if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP' &&
      buffer.readUInt32LE(4) + 8 <= buffer.length) return true
  return false
}

async function fetchValidatedImage(url, { timeoutMs = 4000, fetchImpl = fetch } = {}) {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) })
  if (!response.ok) throw new Error(`Image fetch failed: HTTP ${response.status}`)
  const buffer = Buffer.from(await response.arrayBuffer())
  if (!isSupportedImageBuffer(buffer)) throw new Error('Unsupported image format')
  return buffer
}

module.exports = { isJpegBuffer, isSupportedImageBuffer, fetchValidatedImage }
