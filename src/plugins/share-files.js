'use strict'

const fs = require('node:fs')
const { isOwnerNumber } = require('../lib/owner')
const path = require('node:path')

const { createBotArchive } = require('../lib/source-archive')
const { dataPath, PROJECT_ROOT } = require('../lib/storage')

const API_ARCHIVE = path.join(__dirname, '../../assets/BAYMAX-MD-APIs.zip')
const PLUGIN_ARCHIVE = path.join(__dirname, '../../assets/BAYMAX-MD-Plugins.zip')

function isOwner(message, jid, ownerNumber) {
  if (message?.key?.fromMe) return true
  const sender = message?.key?.participant || jid
  const senderNumber = String(sender).split(':')[0].split('@')[0]
  return isOwnerNumber(senderNumber, ownerNumber)
}

async function sendArchive({ socket, jid, message, filePath, fileName, caption }) {
  if (!fs.existsSync(filePath)) {
    await socket.sendMessage(jid, { text: `The ${fileName} archive is not available in this deployment.` }, { quoted: message })
    return
  }
  await socket.sendMessage(jid, {
    document: fs.readFileSync(filePath),
    mimetype: 'application/zip',
    fileName,
    caption
  }, { quoted: message })
}

module.exports = {
  command: ['shareapi', 'plugin', 'sharebaymax'],
  description: 'owner-only API, plugin, or complete BAYMAX MD source ZIP sharing',

  async execute({ socket, jid, message, command, config }) {
    if (!isOwner(message, jid, config?.ownerNumber)) {
      await socket.sendMessage(jid, { text: 'Only the BAYMAX MD owner can share API or plugin archives.' }, { quoted: message })
      return
    }

    if (command === 'sharebaymax') {
      let archive
      try {
        await socket.sendMessage(jid, { text: 'Preparing the complete BAYMAX MD source ZIP without login sessions, passwords, or downloaded data…' }, { quoted: message })
        archive = await createBotArchive({ root: PROJECT_ROOT, customPluginDir: dataPath('custom-plugins') })
        await sendArchive({ socket, jid, message, filePath: archive.path, fileName: 'BAYMAX_MD_multisession.zip', caption: 'Complete BAYMAX MD multi-session bot • sessions and secrets excluded • © Cyberdogg • Credits: Tylor White' })
      } finally {
        if (archive?.path) fs.rmSync(archive.path, { force: true })
      }
      return
    }

    if (command === 'shareapi') {
      await sendArchive({
        socket,
        jid,
        message,
        filePath: API_ARCHIVE,
        fileName: 'BAYMAX-MD-APIs.zip',
        caption: 'BAYMAX MD API catalog • © Cyberdogg • Credits: Tylor White'
      })
      return
    }

    await sendArchive({
      socket,
      jid,
      message,
      filePath: PLUGIN_ARCHIVE,
      fileName: 'BAYMAX-MD-Plugins.zip',
      caption: 'BAYMAX MD plugins • © Cyberdogg • Credits: Tylor White'
    })
  }
}
