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

function createRepoPlugin(deps = {}) {
  const getRepoImpl = deps.getRepo || getRepo
  const sendButtonsImpl = deps.sendButtons || sendButtons
  const env = deps.env || process.env
  return {
    command: ['repo', 'source'],
    category: 'tools',
    description: 'show the BAYMAX MD GitHub repo, forks, stars and details',

    async execute({ socket, message, jid, logger }) {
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
      const plainSend = withSendTimeout(socket.sendMessage.bind(socket), timeoutMs, 'Repo send')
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
        console.log(`[REPO] Repo image/button send failed chat=${jid} error=${describeSendError(error)}; sending bare repo text`)
        logger?.warn?.({ err: error, jid }, 'Repo send failed; sending bare repo text')
        if (avatar && avatar !== image) {
          try {
            return await plainSend(jid, { image: { url: avatar }, caption: text.slice(0, 1000) }, { quoted: message })
          } catch (avatarError) {
            console.log(`[REPO] Repo avatar send failed chat=${jid} error=${describeSendError(avatarError)}; sending bare repo text`)
          }
        }
        return plainSend(jid, { text })
      }
    }
  }
}

module.exports = createRepoPlugin()
module.exports.createRepoPlugin = createRepoPlugin
