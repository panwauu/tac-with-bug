import type { ModerationStatus } from '../sharedTypes/typesReports'
import { getUnauthenticatedSocket, getUsersWithSockets, UserWithSocket } from '../test/handleUserSockets'
import { closeSockets } from '../test/handleSocket'
import type { GeneralSocketC } from '../test/socket'
import { createGame, getGame } from '../services/game'
import { getUser } from '../services/user'

describe('Moderation test suite via socket.io', () => {
  // UserA (index 0) is admin in the test database, the others are normal users
  let usersWithSockets: UserWithSocket[]
  let unauthenticatedSocket: GeneralSocketC

  beforeAll(async () => {
    usersWithSockets = await getUsersWithSockets({ n: 6 })
    unauthenticatedSocket = await getUnauthenticatedSocket()
  })

  afterAll(async () => {
    await closeSockets([...usersWithSockets, unauthenticatedSocket])
  })

  const report = (i: number, username: string, category = 'username', body = '') =>
    usersWithSockets[i].socket.emitWithAck(5000, 'moderation:report', { username, category: category as any, body })

  test('Reporting needs a login and valid data', async () => {
    const unauth = await unauthenticatedSocket.emitWithAck(5000, 'moderation:report', { username: usersWithSockets[1].username, category: 'chat', body: '' })
    expect(unauth.status).toBe(500)

    const wrongCategory = await report(1, usersWithSockets[2].username, 'something')
    expect(wrongCategory.status).toBe(422)

    const tooLong = await report(1, usersWithSockets[2].username, 'chat', 'x'.repeat(501))
    expect(tooLong.status).toBe(422)

    const self = await report(1, usersWithSockets[1].username)
    expect(self.status).toBe(400)
    expect(self.error).toBe('SELF_REPORT')

    const unknown = await report(1, 'NoSuchUserAtAll')
    expect(unknown.status).toBe(400)
    expect(unknown.error).toBe('USER_NOT_FOUND')
  })

  test('A report reaches the admin, a second one of the same reporter is refused', async () => {
    const status = usersWithSockets[0].socket.oncePromise('moderation:status') as Promise<ModerationStatus>
    const res = await report(1, usersWithSockets[2].username, 'description', 'rude profile text')
    expect(res.status).toBe(200)
    expect((await status).openReports).toBe(1)

    const again = await report(1, usersWithSockets[2].username, 'chat')
    expect(again.status).toBe(400)
    expect(again.error).toBe('ALREADY_REPORTED')
  })

  test('Only moderators see the reports', async () => {
    const normal = await usersWithSockets[1].socket.emitWithAck(5000, 'moderation:reports')
    expect(normal.status).toBe(403)

    const admin = await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:reports')
    expect(admin.status).toBe(200)
    expect(admin.data).toHaveLength(1)
    expect(admin.data?.[0].username).toBe(usersWithSockets[2].username)
    expect(admin.data?.[0].reports[0]).toMatchObject({ reporter: usersWithSockets[1].username, category: 'description', body: 'rude profile text' })
  })

  test('Dismissing closes the reports', async () => {
    const normal = await usersWithSockets[1].socket.emitWithAck(5000, 'moderation:dismiss', usersWithSockets[2].username)
    expect(normal.status).toBe(403)

    const res = await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:dismiss', usersWithSockets[2].username)
    expect(res.status).toBe(200)
    const reports = await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:reports')
    expect(reports.data).toEqual([])
  })

  test('Reports alone never block a user, however many there are', async () => {
    const target = usersWithSockets[5]
    for (const i of [1, 2, 3, 4]) {
      expect((await report(i, target.username, 'chat', 'insults')).status).toBe(200)
    }

    const message = await target.socket.emitWithAck(5000, 'channel:sendMessage', { channel: 'general', body: 'hello' })
    expect(message.status).toBe(200)

    const reports = await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:reports')
    const entry = reports.data?.find((r) => r.username === target.username)
    expect(entry?.reports).toHaveLength(4)
    expect(entry?.blockedUntil).toBeNull()

    await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:dismiss', target.username)
  })

  test('A moderator blocks a user and resets the profile text', async () => {
    const target = usersWithSockets[4]
    await testServer.pgPool.query("UPDATE users SET user_description = 'bad words' WHERE id = $1;", [target.id])
    expect((await report(1, target.username, 'description')).status).toBe(200)

    const invalid = await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:block', { username: target.username, days: 0, reason: 'x', resetProfile: true })
    expect(invalid.status).toBe(422)

    const res = await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:block', { username: target.username, days: 7, reason: 'Profile text', resetProfile: true })
    expect(res.status).toBe(200)

    const user = await testServer.pgPool.query('SELECT user_description FROM users WHERE id = $1;', [target.id])
    expect(user.rows[0].user_description).toBe('')
    const blocked = await target.socket.emitWithAck(5000, 'channel:sendMessage', { channel: 'general', body: 'hello' })
    expect(blocked.error).toBe('BlockedByModeration')
    const reports = await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:reports')
    expect(reports.data?.find((r) => r.username === target.username)).toBeUndefined()

    await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:unblock', target.username)
  })

  test('The history of a user shows all blocks and reports, the blocked list shows running blocks', async () => {
    const target = usersWithSockets[4]
    const normal = await usersWithSockets[1].socket.emitWithAck(5000, 'moderation:history', target.username)
    expect(normal.status).toBe(403)
    const unknown = await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:history', 'NoSuchUserAtAll')
    expect(unknown.status).toBe(400)
    expect(unknown.error).toBe('USER_NOT_FOUND')

    // The block of the previous test was lifted again: the history keeps it, the blocked list does not show the user
    const lifted = await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:history', target.username)
    expect(lifted.status).toBe(200)
    expect(lifted.data?.blockedUntil).toBeNull()
    expect(lifted.data?.blocks).toHaveLength(1)
    expect(lifted.data?.blocks[0]).toMatchObject({ reason: 'Profile text', moderator: usersWithSockets[0].username })
    expect(lifted.data?.reports).toHaveLength(1)
    expect(lifted.data?.reports[0]).toMatchObject({ reporter: usersWithSockets[1].username, category: 'description', handledBy: usersWithSockets[0].username })
    expect(lifted.data?.reports[0].handled).not.toBeNull()

    const notBlocked = await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:blocked')
    expect(notBlocked.status).toBe(200)
    expect(notBlocked.data?.find((b) => b.username === target.username)).toBeUndefined()

    // A new block appears in the history and in the blocked list, with the moderator and the reason
    const res = await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:block', { username: target.username, days: 30, reason: 'Chat: insults', resetProfile: false })
    expect(res.status).toBe(200)
    const history = await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:history', target.username)
    expect(history.data?.blockedUntil).not.toBeNull()
    expect(history.data?.blocks).toHaveLength(2)
    expect(history.data?.blocks[0].reason).toBe('Chat: insults')
    expect(history.data?.blocks[0].blockedUntil).toBe(history.data?.blockedUntil)

    const blocked = await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:blocked')
    expect(blocked.data?.find((b) => b.username === target.username)).toMatchObject({ reason: 'Chat: insults', moderator: usersWithSockets[0].username })
    const forbidden = await usersWithSockets[1].socket.emitWithAck(5000, 'moderation:blocked')
    expect(forbidden.status).toBe(403)

    // Unblocking without open reports works as well and removes the user from the blocked list
    const unblock = await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:unblock', target.username)
    expect(unblock.status).toBe(200)
    const afterwards = await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:blocked')
    expect(afterwards.data?.find((b) => b.username === target.username)).toBeUndefined()
    const message = await target.socket.emitWithAck(5000, 'channel:sendMessage', { channel: 'general', body: 'hello again' })
    expect(message.status).toBe(200)
  })

  test('A block can also keep the user from playing: no waiting games, a bot takes over his running games', async () => {
    const target = usersWithSockets[5]
    const other = usersWithSockets[1]
    const block = (playBlocked?: boolean) =>
      usersWithSockets[0].socket.emitWithAck(5000, 'moderation:block', { username: target.username, days: 3, reason: 'Test', resetProfile: false, playBlocked })
    const createWaiting = (i: UserWithSocket) => i.socket.emitWithAck(5000, 'waiting:createGame', { nPlayers: 4, nTeams: 2, meister: true, private: false })

    // A block without the flag keeps the old behaviour: no chat, but playing is allowed
    expect((await block()).status).toBe(200)
    expect((await createWaiting(target)).status).toBe(200)
    await target.socket.emitWithAck(5000, 'waiting:removePlayer', target.username)
    await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:unblock', target.username)

    // A running game of the target with a human partner and two bots, and a waiting game he sits in
    const game = await createGame(
      testServer.pgPool,
      2,
      [target.id, other.id, null, null],
      [null, null, 19, 19],
      true,
      false,
      ['red', 'blue', 'green', 'yellow'],
      undefined,
      undefined
    )
    expect((await createWaiting(target)).status).toBe(200)

    expect((await block(true)).status).toBe(200)
    // The blocked player himself gets the end of the block from playing and the reason
    const blockedUser = await getUser(testServer.pgPool, { id: target.id })
    expect(blockedUser.isOk() && blockedUser.value.blockedFromPlayingUntil).not.toBeNull()
    expect(blockedUser.isOk() && blockedUser.value.blockedByModerationReason).toBe('Test')

    // His seat went to a bot, his own entry moved outside of the seats, the human partner stays
    const afterwards = await getGame(testServer.pgPool, game.id)
    expect(afterwards.bots[0]).not.toBeNull()
    expect(afterwards.playerIDs.slice(0, 4)).not.toContain(target.id)
    expect(afterwards.playerIDs[1]).toBe(other.id)

    // He left his waiting game and cannot open, join or take over seats
    const waiting = await testServer.pgPool.query('SELECT 1 FROM waitinggames WHERE $1 IN (player0, player1, player2, player3, player4, player5);', [target.id])
    expect(waiting.rowCount).toBe(0)
    const created = await createWaiting(target)
    expect(created.status).toBe(400)
    expect(created.error).toBe('BlockedFromPlaying')

    // Others play as before, and moderators see the kind of block
    expect((await createWaiting(other)).status).toBe(200)
    await other.socket.emitWithAck(5000, 'waiting:removePlayer', other.username)
    const history = await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:history', target.username)
    expect(history.data?.blocks[0].playBlocked).toBe(true)
    const blocked = await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:blocked')
    expect(blocked.data?.find((b) => b.username === target.username)?.playBlocked).toBe(true)

    // After unblocking he can play again
    await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:unblock', target.username)
    expect((await createWaiting(target)).status).toBe(200)
    await target.socket.emitWithAck(5000, 'waiting:removePlayer', target.username)
    await testServer.pgPool.query('UPDATE games SET running = FALSE WHERE id = $1;', [game.id])
  })

  test('A player blocked from playing cannot get ready in a rematch that another player opened', async () => {
    const target = usersWithSockets[5]
    const other = usersWithSockets[1]
    const game = await createGame(
      testServer.pgPool,
      2,
      [target.id, other.id, null, null],
      [null, null, 19, 19],
      true,
      false,
      ['red', 'blue', 'green', 'yellow'],
      undefined,
      undefined
    )
    await testServer.pgPool.query('UPDATE games SET running = FALSE, rematch_open = TRUE WHERE id = $1;', [game.id])
    const block = await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:block', {
      username: target.username,
      days: 3,
      reason: 'Test',
      resetProfile: false,
      playBlocked: true,
    })
    expect(block.status).toBe(200)

    // The rematch seats every player of the finished game, the blocked one included
    const rematch = await other.socket.emitWithAck(5000, 'waiting:createRematch', { gameID: game.id })
    expect(rematch.ok).toBe(true)
    const waiting = await testServer.pgPool.query<{ id: number }>('SELECT id FROM waitinggames WHERE $1 IN (player0, player1, player2, player3, player4, player5);', [target.id])
    expect(waiting.rowCount).toBe(1)

    // No game starts without him being ready, and he cannot get ready
    const ready = await target.socket.emitWithAck(5000, 'waiting:readyPlayer', { gameID: waiting.rows[0].id })
    expect(ready.status).toBe(400)
    expect(ready.error).toBe('BlockedFromPlaying')
    expect((await testServer.pgPool.query('SELECT 1 FROM waitinggames WHERE id = $1;', [waiting.rows[0].id])).rowCount).toBe(1)

    await target.socket.emitWithAck(5000, 'waiting:removePlayer', target.username)
    await other.socket.emitWithAck(5000, 'waiting:removePlayer', other.username)
    await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:unblock', target.username)
  })

  test('A chat message can be reported; the server stores a copy, but only of messages the reporter can see', async () => {
    const target = usersWithSockets[2]
    expect((await target.socket.emitWithAck(5000, 'channel:sendMessage', { channel: 'general', body: 'reported words' })).status).toBe(200)
    const sent = await testServer.pgPool.query('SELECT id FROM channel_messages WHERE sender = $1 ORDER BY id DESC LIMIT 1;', [target.id])
    const channelMessage = { type: 'channel' as const, id: sent.rows[0].id }

    // Not written by the reported user
    const wrongUser = await usersWithSockets[3].socket.emitWithAck(5000, 'moderation:report', {
      username: usersWithSockets[1].username,
      category: 'chat',
      body: '',
      message: channelMessage,
    })
    expect(wrongUser.error).toBe('MESSAGE_NOT_FOUND')

    // A private chat of others can not be pulled into a report
    const chat = await testServer.pgPool.query<{ id: number }>('INSERT INTO chats (group_chat) VALUES (FALSE) RETURNING id;')
    await testServer.pgPool.query('INSERT INTO users_to_chats (userid, chatid) VALUES ($1, $3), ($2, $3);', [target.id, usersWithSockets[4].id, chat.rows[0].id])
    const privat = await testServer.pgPool.query<{ id: number }>("INSERT INTO chat_messages (sender, chatid, body) VALUES ($1, $2, 'private words') RETURNING id;", [
      target.id,
      chat.rows[0].id,
    ])
    const outsider = await usersWithSockets[3].socket.emitWithAck(5000, 'moderation:report', {
      username: target.username,
      category: 'chat',
      body: '',
      message: { type: 'chat', id: privat.rows[0].id },
    })
    expect(outsider.error).toBe('MESSAGE_NOT_FOUND')

    const res = await usersWithSockets[3].socket.emitWithAck(5000, 'moderation:report', {
      username: target.username,
      category: 'chat',
      body: 'please check',
      message: channelMessage,
    })
    expect(res.status).toBe(200)
    const reports = await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:reports')
    const report = reports.data?.find((r) => r.username === target.username)?.reports[0]
    expect(report).toMatchObject({ category: 'chat', body: 'please check', message: 'reported words' })
    expect(report?.messageCreated).not.toBeNull()

    await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:dismiss', target.username)
  })

  test('Moderators see the chat around a reported message, in a channel and in a private chat', async () => {
    const target = usersWithSockets[2]
    const reporter = usersWithSockets[4]
    // The game channel g-424242 does not exist, so the messages go straight into the database
    const insert = (sender: number, body: string) =>
      testServer.pgPool.query<{ id: number }>("INSERT INTO channel_messages (channel, sender, body) VALUES ('g-424242', $1, $2) RETURNING id;", [sender, body])
    await insert(reporter.id, 'before one')
    await insert(target.id, 'before two')
    const reported = await insert(target.id, 'the reported words')
    await insert(reporter.id, 'after one')

    const res = await reporter.socket.emitWithAck(5000, 'moderation:report', {
      username: target.username,
      category: 'chat',
      body: '',
      message: { type: 'channel', id: reported.rows[0].id },
    })
    expect(res.status).toBe(200)
    const reports = await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:reports')
    const reportID = reports.data?.find((r) => r.username === target.username)?.reports[0].id
    expect(reportID).toBeGreaterThan(0)

    const normal = await reporter.socket.emitWithAck(5000, 'moderation:reportContext', reportID ?? 0)
    expect(normal.status).toBe(403)

    const context = await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:reportContext', reportID ?? 0)
    expect(context.status).toBe(200)
    expect(context.data?.place).toEqual({ type: 'game', gameID: 424242 })
    expect(context.data?.messages.map((m) => m.body)).toEqual(['before one', 'before two', 'the reported words', 'after one'])
    expect(context.data?.messages.map((m) => m.reported)).toEqual([false, false, true, false])
    expect(context.data?.messages[0].sender).toBe(reporter.username)
    expect(context.data?.moreBefore).toBe(false)
    expect(context.data?.moreAfter).toBe(false)
    await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:dismiss', target.username)

    // Private chat: the members are named, only this chat is shown
    const chat = await testServer.pgPool.query<{ id: number }>('INSERT INTO chats (group_chat) VALUES (FALSE) RETURNING id;')
    await testServer.pgPool.query('INSERT INTO users_to_chats (userid, chatid) VALUES ($1, $3), ($2, $3);', [target.id, reporter.id, chat.rows[0].id])
    const inChat = (sender: number, body: string) =>
      testServer.pgPool.query<{ id: number }>('INSERT INTO chat_messages (sender, chatid, body) VALUES ($1, $2, $3) RETURNING id;', [sender, chat.rows[0].id, body])
    await inChat(reporter.id, 'hello')
    const rude = await inChat(target.id, 'rude answer')
    const res2 = await reporter.socket.emitWithAck(5000, 'moderation:report', {
      username: target.username,
      category: 'chat',
      body: '',
      message: { type: 'chat', id: rude.rows[0].id },
    })
    expect(res2.status).toBe(200)
    const reports2 = await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:reports')
    const reportID2 = reports2.data?.find((r) => r.username === target.username)?.reports[0].id ?? 0
    const context2 = await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:reportContext', reportID2)
    expect(context2.data?.place).toEqual({ type: 'chat', group: false, groupName: null, members: [reporter.username, target.username].sort() })
    expect(context2.data?.messages.map((m) => [m.body, m.reported])).toEqual([
      ['hello', false],
      ['rude answer', true],
    ])

    // A report without a chat message has no context
    await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:dismiss', target.username)
    await reporter.socket.emitWithAck(5000, 'moderation:report', { username: target.username, category: 'username', body: '' })
    const reports3 = await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:reports')
    const reportID3 = reports3.data?.find((r) => r.username === target.username)?.reports[0].id ?? 0
    const context3 = await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:reportContext', reportID3)
    expect(context3.error).toBe('MESSAGE_NOT_FOUND')
    await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:dismiss', target.username)
  })

  test('For a report from the profile, moderators see the recent public and game chat messages, never private chats', async () => {
    const target = usersWithSockets[3]
    const reporter = usersWithSockets[5]
    const inChannel = (channel: string, sender: number, body: string, daysAgo = 0) =>
      testServer.pgPool.query<{ id: number }>(
        'INSERT INTO channel_messages (channel, sender, body, created) VALUES ($1, $2, $3, NOW() - make_interval(days => $4)) RETURNING id;',
        [channel, sender, body, daysAgo]
      )
    await inChannel('g-515151', target.id, 'too old', 20)
    await inChannel('g-515151', reporter.id, 'question in game')
    const inGame = await inChannel('g-515151', target.id, 'rude in game', 2)
    await inChannel('w-77', target.id, 'rude in waiting room', 1)
    await inChannel('general', target.id, 'rude in general')
    const chat = await testServer.pgPool.query<{ id: number }>('INSERT INTO chats (group_chat) VALUES (FALSE) RETURNING id;')
    await testServer.pgPool.query('INSERT INTO users_to_chats (userid, chatid) VALUES ($1, $2);', [target.id, chat.rows[0].id])
    await testServer.pgPool.query('INSERT INTO chat_messages (sender, chatid, body) VALUES ($1, $2, $3);', [target.id, chat.rows[0].id, 'private words'])

    // Reported from the profile: no message
    const res = await reporter.socket.emitWithAck(5000, 'moderation:report', { username: target.username, category: 'chat', body: 'insults everybody' })
    expect(res.status).toBe(200)
    // Written after the report: not part of it
    await inChannel('general', target.id, 'after the report')
    const reports = await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:reports')
    const reportID = reports.data?.find((r) => r.username === target.username)?.reports[0].id ?? 0
    expect(reportID).toBeGreaterThan(0)

    expect((await reporter.socket.emitWithAck(5000, 'moderation:recentMessages', reportID)).status).toBe(403)
    const recent = await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:recentMessages', reportID)
    expect(recent.status).toBe(200)
    expect(recent.data?.messages.map((m) => m.body)).toEqual(['rude in general', 'rude in waiting room', 'rude in game'])
    expect(recent.data?.messages.map((m) => m.place)).toEqual([{ type: 'channel', channel: 'general' }, { type: 'waiting' }, { type: 'game', gameID: 515151 }])
    expect(recent.data?.more).toBe(false)

    // The chat around one of them
    const context = await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:recentMessageContext', { reportID, messageID: inGame.rows[0].id })
    expect(context.status).toBe(200)
    expect(context.data?.messages.map((m) => [m.body, m.reported])).toEqual([
      ['too old', false],
      ['question in game', false],
      ['rude in game', true],
    ])
    // Only messages of the reported user from that time can be opened
    const other = await inChannel('g-515151', reporter.id, 'not his')
    const refused = await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:recentMessageContext', { reportID, messageID: other.rows[0].id })
    expect(refused.error).toBe('MESSAGE_NOT_FOUND')
    expect((await reporter.socket.emitWithAck(5000, 'moderation:recentMessageContext', { reportID, messageID: inGame.rows[0].id })).status).toBe(403)
    await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:dismiss', target.username)
  })

  test('Only admins name moderators, who then see the reports', async () => {
    const notAdmin = await usersWithSockets[1].socket.emitWithAck(5000, 'moderation:setModerator', { username: usersWithSockets[1].username, moderator: true })
    expect(notAdmin.status).toBe(403)

    const status = usersWithSockets[3].socket.oncePromise('moderation:status') as Promise<ModerationStatus>
    const res = await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:setModerator', { username: usersWithSockets[3].username, moderator: true })
    expect(res.status).toBe(200)
    expect(res.data).toEqual([usersWithSockets[3].username])
    expect(await status).toMatchObject({ moderator: true, admin: false })

    const reports = await usersWithSockets[3].socket.emitWithAck(5000, 'moderation:reports')
    expect(reports.status).toBe(200)

    // A moderator can not name other moderators
    const byModerator = await usersWithSockets[3].socket.emitWithAck(5000, 'moderation:setModerator', { username: usersWithSockets[1].username, moderator: true })
    expect(byModerator.status).toBe(403)

    await usersWithSockets[0].socket.emitWithAck(5000, 'moderation:setModerator', { username: usersWithSockets[3].username, moderator: false })
    const afterwards = await usersWithSockets[3].socket.emitWithAck(5000, 'moderation:reports')
    expect(afterwards.status).toBe(403)
  })
})
