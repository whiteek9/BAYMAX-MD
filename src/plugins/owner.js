'use strict'

// BAYMAX MD owner: Cyberdogg. Credits: Tylor White.
const OWNER_NAME = 'Cyberdogg'
const CREDITS = 'Tylor White'
const KNOWN_CONTACT_NAMES = {
  263778817765: 'Cyberdogg',
  254748840328: 'Tylor White'
}

function contactDisplayName(contactNumber, index, env = process.env) {
  const configured = String(env.OWNER_CONTACT_NAMES || '').split(',').map((value) => value.trim())
  if (configured[index]) return configured[index]
  return KNOWN_CONTACT_NAMES[contactNumber] || `BAYMAX MD Owner ${index + 1}`
}

module.exports = {
  command: 'owner',
  description: 'show the bot owner (Cyberdogg, credits: Tylor White)',
  contactDisplayName,

  async execute({ socket, jid, config, message }) {
    const number = String(config?.ownerNumber || '').replace(/[^0-9,]/g, '').split(',').filter(Boolean)[0]
    await socket.sendMessage(jid, {
      text: [
        '👑 *BAYMAX MD Owner*',
        '',
        `*Owner:* ${OWNER_NAME}`,
        `🎖️ *Credits:* ${CREDITS}`,
        ...(number ? [`📱 *Number:* +${number}`] : []),
        '',
        'Owner contacts below 👇'
      ].join('\n')
    }, { quoted: message })

    const configuredContacts = process.env.OWNER_CONTACT_NUMBERS || '+263778817765,+93768814785,+254748840328'
    const contacts = configuredContacts
      .split(',')
      .map((value) => value.replace(/[^0-9]/g, ''))
      .filter((value, index, values) => value.length >= 7 && value.length <= 15 && values.indexOf(value) === index)

    for (const [index, contactNumber] of contacts.entries()) {
      const displayName = contactDisplayName(contactNumber, index)
      const vcard = [
        'BEGIN:VCARD',
        'VERSION:3.0',
        `FN:${displayName}`,
        `TEL;type=CELL;type=VOICE;waid=${contactNumber}:+${contactNumber}`,
        'END:VCARD'
      ].join('\n')
      await socket.sendMessage(jid, {
        contacts: {
          displayName,
          contacts: [{ vcard }]
        }
      }, { quoted: message })
    }
  }
}
