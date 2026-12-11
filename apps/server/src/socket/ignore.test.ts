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
