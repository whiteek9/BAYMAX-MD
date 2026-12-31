'use strict'

const { resolveRepo, formatRepo, fallbackText, getRepo } = require('../lib/repo-info')
const { sendButtons, describeSendError } = require('../lib/buttons')

const DEFAULT_REPO_IMAGE = 'https://files.catbox.moe/jtiunz.jpg'

function withSendTimeout(send, timeoutMs, label) {
  return async (...args) => {
    let timer
    try {
      return await Promise.race([
        Promise.resolve().then(() => send(...args)),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs); timer.unref?.() })
      ])
    } finally { clearTimeout(timer) }
  }
}

// WhatsApp socket dropped mid-send (reconnect in progress). Retrying the
// bare repo text once the socket is back beats surfacing the raw error.
function isConnectionClosedError(error) {
  const code = Number(error?.output?.statusCode || error?.data?.statusCode || error?.statusCode || error?.status || 0)
  const text = String(error?.message || error || '')
  return code === 408 || code === 428 || code === 440 ||
    /connection closed|connection terminated|stream errored|timed? ?out|socket.*(closed|hang up)|econnreset|epipe/i.test(text)
}

function createRepoPlugin(deps = {}) {
  const getRepoImpl = deps.getRepo || getRepo
  const sendButtonsImpl = deps.sendButtons || sendButtons
  const sleep = deps.sleep || ((ms) => new Promise((resolve) => { const t = setTimeout(resolve, ms); t.unref?.() }))
  const env = deps.env || process.env
  return {
    command: ['repo', 'source'],
    category: 'tools',
    description: 'show the BAYMAX MD GitHub repo, forks, stars and details',

    async execute({ socket, message, jid, logger, getSocket }) {
      const target = resolveRepo(env)
      let text
      let avatar = ''
      try {
        const { repo, stale } = await getRepoImpl(target)
        text = formatRepo(repo, { stale })
        avatar = repo.owner?.avatar_url || ''
      } catch (error) {
        // GitHub timeout/rate-limit/offline: static repo info still sends.
        console.log(`[REPO] GitHub fetch failed chat=${jid} error=${describeSendError(error)}; sending static repo info`)
        logger?.warn?.({ err: error, jid }, 'Repo GitHub fetch failed; sending static repo info')
        text = fallbackText(target, error)
      }
      const image = /^(off|none|false)$/i.test(String(env.REPO_IMAGE_URL || '')) ? '' : (env.REPO_IMAGE_URL || DEFAULT_REPO_IMAGE)
      const timeoutMs = Math.max(1000, Number(env.REPO_SEND_TIMEOUT_MS || 4000))
      const liveSocket = () => (typeof getSocket === 'function' && getSocket()) || socket
      const plainSendFor = (sock) => withSendTimeout(sock.sendMessage.bind(sock), timeoutMs, 'Repo send')
      const plainSend = plainSendFor(socket)
      // Connection dropped: wait for the reconnect, then deliver the bare
      // repo text on the fresh socket. If it is still down, queue a few
      // background retries instead of failing the command in the chat.
      const retryAfterReconnect = async (firstError) => {
        const delayMs = Math.max(0, Number(env.REPO_RETRY_DELAY_MS ?? 3000))
        console.log(`[REPO] Connection closed sending repo chat=${jid} error=${describeSendError(firstError)}; retrying bare repo text after reconnect`)
        logger?.warn?.({ err: firstError, jid }, 'Repo send hit connection closed; retrying after reconnect')
        await sleep(delayMs)
        try {
          const result = await plainSendFor(liveSocket())(jid, { text })
          console.log(`[REPO] Bare repo text delivered after reconnect chat=${jid}`)
          return result
        } catch (retryError) {
          if (!isConnectionClosedError(retryError)) throw retryError
          console.log(`[REPO] Still reconnecting chat=${jid}; queueing bare repo text retry`)
          ;(async () => {
            for (let attempt = 1; attempt <= 6; attempt += 1) {
              await sleep(Math.max(1000, delayMs || 5000))
              try {
                await plainSendFor(liveSocket())(jid, { text })
                console.log(`[REPO] Queued bare repo text delivered chat=${jid} attempt=${attempt}`)
                return
              } catch (queuedError) {
                if (!isConnectionClosedError(queuedError)) {
                  console.log(`[REPO] Queued repo text failed chat=${jid} error=${describeSendError(queuedError)}`)
                  return
                }
              }
            }
            console.log(`[REPO] Queued repo text gave up chat=${jid} after 6 attempts`)
          })().catch(() => {})
          return { queued: true }
        }
      }
      try {
        // One button attempt; bad-request is cached per session by
        // sendButtons and plain image/text is delivered in the same chat.
        return await sendButtonsImpl(socket, jid, {
          text,
          footer: 'BAYMAX MD',
          ...(image ? { image: { url: image } } : {}),
          buttons: [{ url: target.url, text: '📦 Open repo' }]
        }, { quoted: message, plainSend, mediaTimeoutMs: timeoutMs, relayTimeoutMs: timeoutMs })
      } catch (error) {
        if (isConnectionClosedError(error)) return retryAfterReconnect(error)
        console.log(`[REPO] Repo image/button send failed chat=${jid} error=${describeSendError(error)}; sending bare repo text`)
        logger?.warn?.({ err: error, jid }, 'Repo send failed; sending bare repo text')
        if (avatar && avatar !== image) {
          try {
            return await plainSend(jid, { image: { url: avatar }, caption: text.slice(0, 1000) }, { quoted: message })
          } catch (avatarError) {
            console.log(`[REPO] Repo avatar send failed chat=${jid} error=${describeSendError(avatarError)}; sending bare repo text`)
          }
        }
        try {
          return await plainSend(jid, { text })
        } catch (bareError) {
          if (isConnectionClosedError(bareError)) return retryAfterReconnect(bareError)
          throw bareError
        }
      }
    }
  }
}

module.exports = createRepoPlugin()
module.exports.createRepoPlugin = createRepoPlugin
module.exports.isConnectionClosedError = isConnectionClosedError
