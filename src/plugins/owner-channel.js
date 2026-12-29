const CHANNEL_URL = process.env.AUTO_FOLLOW_CHANNEL_URL || ''

module.exports = {
  command: 'ownerchannel',
  aliases: ['channel'],
  description: 'send the BAYMAX MD WhatsApp Channel link',

  async execute({ socket, jid }) {
    await socket.sendMessage(jid, {
      text: `*BAYMAX MD Channel*\n\n${CHANNEL_URL}`
    })
  }
}
