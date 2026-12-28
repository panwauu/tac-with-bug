import type pg from 'pg'
import Joi from 'joi'
import type { GeneralSocketS } from '../sharedTypes/GeneralNamespaceDefinition'
import { getIgnoredUsernames, setIgnored } from '../services/ignore'
import logger from '../helpers/logger'

/**
 * Users hide other users. The clients hide the messages of the ignored users themselves (channels are sent to
 * everybody at once); the server keeps the list for all devices and stops new chats and friend requests
 * from them (chat.ts, friends.ts).
 */
export function registerIgnoreHandlers(pgPool: pg.Pool, socket: GeneralSocketS) {
  socket.on('ignore:list', async (cb) => {
    if (socket.data.userID === undefined) return cb({ status: 500, error: 'UNAUTH' })
    try {
      return cb({ status: 200, data: await getIgnoredUsernames(pgPool, socket.data.userID) })
    } catch (err) {
      logger.error('Error in ignore:list', err)
      return cb({ status: 500, error: err })
    }
  })

  socket.on('ignore:set', async (data, cb) => {
    if (socket.data.userID === undefined) return cb({ status: 500, error: 'UNAUTH' })

    const schema = Joi.object({ username: Joi.string().required(), ignore: Joi.boolean().required() })
    const { error } = schema.validate(data)
    if (error != null) return cb({ status: 422, error })

    try {
      const res = await setIgnored(pgPool, socket.data.userID, data.username, data.ignore)
      if (res.isErr()) return cb({ status: 400, error: res.error })
      return cb({ status: 200, data: res.value })
    } catch (err) {
      logger.error('Error in ignore:set', err)
      return cb({ status: 500, error: err })
    }
  })
}
