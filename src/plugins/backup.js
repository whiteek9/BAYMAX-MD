'use strict'

const { DATA_DIR, AUTH_DIR, exportSessionBundle } = require('../lib/storage')
const { deliverSessionId } = require('../lib/get-session')
const { resolveOwnJid } = require('../lib/dm-reliability')

// .backup / .sessionid / .getsession — export the portable SESSION_ID.
// SECURITY: only the session's own number (the deployer) can retrieve it,
// and it is delivered only to their private DM — never in a group, and not
// to built-in/configured owners who did not deploy this session.
module.exports = {
  command: ['backup', 'sessionid', 'getsession'],
  category: 'owner',
  description: 'get your portable SESSION_ID privately (deployer only) so restarts never lose your session',

  async execute({ socket, message, jid }) {
    const deployerJid = resolveOwnJid({ user: socket?.user })
    return deliverSessionId({
      socket,
      message,
      jid,
      deployerJid,
      exportSessionBundle,
      dataDir: DATA_DIR,
      authDir: AUTH_DIR
    })
  }
}
