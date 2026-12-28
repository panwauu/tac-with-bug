import { getUsersWithSockets, UserWithSocket } from '../test/handleUserSockets'
import { closeSockets } from '../test/handleSocket'

describe('Users hide other users', () => {
  let users: UserWithSocket[]

  beforeAll(async () => {
    users = await getUsersWithSockets({ n: 3 })
  })

  afterAll(async () => {
    await testServer.pgPool.query('DELETE FROM user_ignores WHERE userid = ANY($1::int[]);', [users.map((u) => u.id)])
    await closeSockets(users)
  })

  test('only existing other users can be hidden', async () => {
    expect((await users[0].socket.emitWithAck(5000, 'ignore:list')).data).toEqual([])
    expect((await users[0].socket.emitWithAck(5000, 'ignore:set', { username: 'NobodyWithThisName', ignore: true })).error).toBe('USER_NOT_FOUND')
    expect((await users[0].socket.emitWithAck(5000, 'ignore:set', { username: users[0].username, ignore: true })).error).toBe('SELF_IGNORE')
    expect((await users[0].socket.emitWithAck(5000, 'ignore:set', { username: users[1].username } as any)).status).toBe(422)
  })

  test('a hidden user can no longer start a chat, add to a group or send a friend request', async () => {
    const [a, b, c] = users
    const set = await a.socket.emitWithAck(5000, 'ignore:set', { username: b.username, ignore: true })
    expect(set).toEqual({ status: 200, data: [b.username] })
    // Setting it twice changes nothing
    expect((await a.socket.emitWithAck(5000, 'ignore:set', { username: b.username, ignore: true })).data).toEqual([b.username])
    expect((await a.socket.emitWithAck(5000, 'ignore:list')).data).toEqual([b.username])

    expect((await b.socket.emitWithAck(5000, 'chat:startChat', { userids: [a.id], title: null })).error).toBe('IGNORED')
    expect((await b.socket.emitWithAck(5000, 'friends:request', a.username)).error).toBe('IGNORED')

    const group = await b.socket.emitWithAck(5000, 'chat:startChat', { userids: [c.id], title: 'Group' })
    expect(group.status).toBe(200)
    const groupID = group.data?.chatid ?? -1
    expect((await b.socket.emitWithAck(5000, 'chat:addUser', { chatid: groupID, userid: a.id })).error).toBe('IGNORED')

    // The one who hides can still write to the hidden user
    const own = await a.socket.emitWithAck(5000, 'chat:startChat', { userids: [b.id], title: null })
    expect(own.status).toBe(200)
    const ownID = own.data?.chatid ?? -1

    await b.socket.emitWithAck(5000, 'chat:leaveChat', { chatid: groupID })
    await c.socket.emitWithAck(5000, 'chat:leaveChat', { chatid: groupID })
    await a.socket.emitWithAck(5000, 'chat:leaveChat', { chatid: ownID })
    await b.socket.emitWithAck(5000, 'chat:leaveChat', { chatid: ownID })
  })

  test('messages of a hidden user in a chat that already exists are not counted as unread', async () => {
    const [a, b] = users
    const chat = await a.socket.emitWithAck(5000, 'chat:startChat', { userids: [b.id], title: null })
    expect(chat.status).toBe(200)
    const chatID = chat.data?.chatid ?? -1
    const unread = async (user: UserWithSocket) => (await user.socket.emitWithAck(5000, 'chat:overview:load')).data?.find((c) => c.chatid === chatID)?.numberOfUnread

    // The hidden user can still write there, but the one who hides him gets no unread message (and so no reminder mail)
    expect((await b.socket.emitWithAck(5000, 'chat:sendMessage', { chatid: chatID, body: 'from the hidden user' })).status).toBe(200)
    expect(await unread(a)).toBe(0)
    const pending = await testServer.pgPool.query(
      'SELECT 1 FROM chat_messages_unread JOIN users_to_chats ON users_to_chats.id = chat_messages_unread.users_to_chats_id WHERE users_to_chats.userid = $1 AND users_to_chats.chatid = $2;',
      [a.id, chatID]
    )
    expect(pending.rowCount).toBe(0)

    // The other direction is not touched
    expect((await a.socket.emitWithAck(5000, 'chat:sendMessage', { chatid: chatID, body: 'to the hidden user' })).status).toBe(200)
    expect(await unread(b)).toBe(1)

    await a.socket.emitWithAck(5000, 'chat:leaveChat', { chatid: chatID })
    await b.socket.emitWithAck(5000, 'chat:leaveChat', { chatid: chatID })
  })

  test('showing the user again lifts it', async () => {
    const [a, b] = users
    expect((await a.socket.emitWithAck(5000, 'ignore:set', { username: b.username, ignore: false })).data).toEqual([])
    const chat = await b.socket.emitWithAck(5000, 'chat:startChat', { userids: [a.id], title: null })
    expect(chat.status).toBe(200)
    const chatID = chat.data?.chatid ?? -1
    await a.socket.emitWithAck(5000, 'chat:leaveChat', { chatid: chatID })
    await b.socket.emitWithAck(5000, 'chat:leaveChat', { chatid: chatID })
  })
})
