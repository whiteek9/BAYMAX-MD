'use strict'

const { normalizeStatusEmoji } = require('../lib/status-automation')
const { isOwnerNumber } = require('../lib/owner')

module.exports = {
  command: ['statusemoji', 'statusreact'],
  category: 'owner',
  description: 'choose the emoji BAYMAX MD puts on incoming WhatsApp statuses',

  async execute({ socket, jid, args, message, config, prefix, isOwner }) {
    const sender = message.key.participant || jid
    const senderNumber = sender.split(':')[0].split('@')[0].replace(/[^0-9]/g, '')
    const owner = isOwner || config.isOwner || message.key.fromMe ||
      (config.ownerNumber && isOwnerNumber(senderNumber, config.ownerNumber))
    if (!owner) {
      await socket.sendMessage(jid, { text: 'Only the bot owner can change the status emoji.' })
      return
    }

    const value = (args[0] || '').trim()
    if (!value) {
      const reactOn = config.isAutoLikeStatusEnabled?.() === true
      await socket.sendMessage(jid, {
        text: `Current status emoji: ${config.getStatusEmoji()}\nStatus reactions: ${reactOn ? 'ON' : 'OFF'}\n\nChange it with: ${prefix}statusemoji 🔥`
      })
      return
    }

    const emoji = normalizeStatusEmoji(value)
    if (!emoji) {
      await socket.sendMessage(jid, {
        text: `That is not an emoji I can react with. Send one emoji, like: ${prefix}statusemoji 🔥`
      })
      return
    }

    const saved = config.setStatusEmoji(emoji)
    // Choosing an emoji means they want it used: turn status reactions on too,
    // otherwise the emoji sits saved while nothing ever reacts.
    config.setAutoLikeStatus?.(true)
    await socket.sendMessage(jid, {
      text: `Status emoji is now ${saved}, and status reactions are ON. BAYMAX MD will react to incoming statuses with ${saved}.`
    })
  }
}
