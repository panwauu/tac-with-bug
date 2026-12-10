import type pg from 'pg'
import { Result, err, ok } from 'neverthrow'
import type {
  BlockedUser,
  ModerationBlock,
  HandledReport,
  ReportCategory,
  ReportContext,
  ReportContextMessage,
  ReportContextPlace,
  RecentMessages,
  ReportedMessageRef,
  ReportedUser,
  UserModerationHistory,
} from '../sharedTypes/typesReports'
import { editUserDescription, getUser } from './user'
import { resetModerationDataOfUser, setModerationData } from './moderation'
import { selectRandomProfilePicture } from './picture'

/** Moderators handle reports and block users; admins can do everything moderators can. */
export async function isModerator(pgPool: pg.Pool, userID: number): Promise<boolean> {
  const res = await pgPool.query<{ admin: boolean; moderator: boolean }>('SELECT admin, moderator FROM users WHERE id = $1;', [userID])
  return res.rowCount === 1 && (res.rows[0].admin || res.rows[0].moderator)
}

export type AddReportError = 'USER_NOT_FOUND' | 'SELF_REPORT' | 'ALREADY_REPORTED' | 'MESSAGE_NOT_FOUND'

/**
 * Looks up a reported message. It must be written by the reported user, and a private chat message must be in a
 * chat of the reporter: nobody can pull messages of chats they are not part of into a report.
 */
async function getReportedMessage(pgPool: pg.Pool, reporterID: number, userID: number, ref: ReportedMessageRef): Promise<{ body: string; created: string } | null> {
  const res =
    ref.type === 'channel'
      ? await pgPool.query<{ body: string; created: string }>('SELECT body, created FROM channel_messages WHERE id = $1 AND sender = $2;', [ref.id, userID])
      : await pgPool.query<{ body: string; created: string }>(
          `SELECT m.body, m.created FROM chat_messages m
          JOIN users_to_chats utc ON utc.chatid = m.chatid AND utc.userid = $3
          WHERE m.id = $1 AND m.sender = $2;`,
          [ref.id, userID, reporterID]
        )
  return res.rows[0] ?? null
}

/**
 * Stores a report. A reporter can have only one open report per user. Reports never block anybody
 * by themselves: a few accounts, or bots, could otherwise silence any player. Only moderators block.
 */
export async function addReport(
  pgPool: pg.Pool,
  reporterID: number,
  username: string,
  category: ReportCategory,
  body: string,
  messageRef?: ReportedMessageRef
): Promise<Result<number, AddReportError>> {
  const user = await getUser(pgPool, { username })
  if (user.isErr()) return err('USER_NOT_FOUND')
  if (user.value.id === reporterID) return err('SELF_REPORT')

  const message = messageRef != null ? await getReportedMessage(pgPool, reporterID, user.value.id, messageRef) : null
  if (messageRef != null && message == null) return err('MESSAGE_NOT_FOUND')

  const open = await pgPool.query('SELECT 1 FROM reports WHERE reporterid = $1 AND userid = $2 AND handled IS NULL;', [reporterID, user.value.id])
  if ((open.rowCount ?? 0) > 0) return err('ALREADY_REPORTED')

  await pgPool.query('INSERT INTO reports (reporterid, userid, category, body, message, message_created) VALUES ($1, $2, $3, $4, $5, $6);', [
    reporterID,
    user.value.id,
    category,
    body,
    message?.body ?? null,
    message?.created ?? null,
  ])

  return ok(user.value.id)
}

export async function countOpenReports(pgPool: pg.Pool): Promise<number> {
  const res = await pgPool.query<{ n: number }>('SELECT COUNT(DISTINCT userid)::int AS n FROM reports WHERE handled IS NULL;')
  return res.rows[0].n
}

/** All users with open reports, the most reported first. */
export async function getOpenReports(pgPool: pg.Pool): Promise<ReportedUser[]> {
  const res = await pgPool.query<{
    username: string
    user_description: string
    blockeduntil: string | null
    reports: { id: number; reporter: string | null; category: ReportCategory; body: string; created: string; message: string | null; messageCreated: string | null }[]
  }>(
    `SELECT u.username, u.user_description,
      (SELECT MAX(m.blockeduntil) FROM moderation m WHERE (m.userid = u.id OR m.email = u.email) AND m.blockeduntil > NOW()) AS blockeduntil,
      json_agg(
        json_build_object('id', r.id, 'reporter', r2.username, 'category', r.category, 'body', r.body, 'created', r.created, 'message', r.message, 'messageCreated', r.message_created)
        ORDER BY r.created DESC
      ) AS reports
    FROM reports r
    JOIN users u ON u.id = r.userid
    LEFT JOIN users r2 ON r2.id = r.reporterid
    WHERE r.handled IS NULL
    GROUP BY u.id
    ORDER BY COUNT(*) DESC, MAX(r.created) DESC;`
  )
  return res.rows.map((row) => ({
    username: row.username,
    userDescription: row.user_description,
    blockedUntil: row.blockeduntil,
    reports: row.reports,
  }))
}

/** All users who are blocked at the moment, the longest block first. Blocks can also be stored by email only. */
export async function getBlockedUsers(pgPool: pg.Pool): Promise<BlockedUser[]> {
  const res = await pgPool.query<{ username: string; blockeduntil: string; reason: string | null; moderator: string | null; play_blocked: boolean }>(
    `SELECT * FROM (
      SELECT DISTINCT ON (u.id) u.username, m.blockeduntil, m.reason, u2.username AS moderator,
        EXISTS (SELECT 1 FROM moderation p WHERE (p.userid = u.id OR p.email = u.email) AND p.blockeduntil > NOW() AND p.play_blocked) AS play_blocked
      FROM moderation m
      JOIN users u ON (m.userid = u.id OR m.email = u.email)
      LEFT JOIN users u2 ON u2.id = m.insertedbyuserid
      WHERE m.blockeduntil > NOW()
      ORDER BY u.id, m.blockeduntil DESC
    ) b ORDER BY b.blockeduntil DESC;`
  )
  return res.rows.map((row) => ({ username: row.username, blockedUntil: row.blockeduntil, reason: row.reason, moderator: row.moderator, playBlocked: row.play_blocked }))
}

/** The whole moderation history of a user: current block, all blocks ever issued and all reports with their outcome. */
export async function getUserHistory(pgPool: pg.Pool, username: string): Promise<Result<UserModerationHistory, 'USER_NOT_FOUND'>> {
  const user = await getUser(pgPool, { username })
  if (user.isErr()) return err('USER_NOT_FOUND')

  const blocks = await pgPool.query<{ created: string; blockeduntil: string; reason: string | null; moderator: string | null; play_blocked: boolean }>(
    `SELECT m.created, m.blockeduntil, m.reason, u2.username AS moderator, m.play_blocked
    FROM moderation m
    LEFT JOIN users u2 ON u2.id = m.insertedbyuserid
    WHERE m.userid = $1 OR m.email = $2
    ORDER BY m.created DESC, m.id DESC;`,
    [user.value.id, user.value.email]
  )
  const reports = await pgPool.query<{
    id: number
    reporter: string | null
    category: ReportCategory
    body: string
    created: string
    handled: string | null
    handledby: string | null
    message: string | null
    message_created: string | null
  }>(
    `SELECT r.id, r1.username AS reporter, r.category, r.body, r.created, r.handled, r2.username AS handledby, r.message, r.message_created
    FROM reports r
    LEFT JOIN users r1 ON r1.id = r.reporterid
    LEFT JOIN users r2 ON r2.id = r.handledbyuserid
    WHERE r.userid = $1
    ORDER BY r.created DESC;`,
    [user.value.id]
  )

  const now = Date.now()
  const running = blocks.rows.filter((b) => new Date(b.blockeduntil).getTime() > now).map((b) => b.blockeduntil)
  const blockedUntil = running.length === 0 ? null : running.reduce((a, b) => (new Date(a) > new Date(b) ? a : b))

  return ok({
    username: user.value.username,
    blockedUntil,
    blocks: blocks.rows.map((b): ModerationBlock => ({ created: b.created, blockedUntil: b.blockeduntil, reason: b.reason, moderator: b.moderator, playBlocked: b.play_blocked })),
    reports: reports.rows.map((r): HandledReport => ({
      id: r.id,
      reporter: r.reporter,
      category: r.category,
      body: r.body,
      created: r.created,
      handled: r.handled,
      handledBy: r.handledby,
      message: r.message,
      messageCreated: r.message_created,
    })),
  })
}

/** Messages shown before and after a reported message */
const contextBefore = 25
const contextAfter = 10

/**
 * The chat around a reported message, so that moderators see what led to it and how it went on.
 * The report keeps only a copy of the message and its time; the message is found again by its sender
 * and time (to the millisecond) and, among several in that millisecond, by its text; this also works for
 * reports made before this existed.
 * Only the chat that the reporter was part of is shown, never other chats of the reported user.
 */
export async function getReportContext(pgPool: pg.Pool, reportID: number): Promise<Result<ReportContext, 'REPORT_NOT_FOUND' | 'MESSAGE_NOT_FOUND'>> {
  const report = await pgPool.query<{ has_message: boolean }>('SELECT message_created IS NOT NULL AS has_message FROM reports WHERE id = $1;', [reportID])
  if (report.rowCount !== 1) return err('REPORT_NOT_FOUND')
  if (!report.rows[0].has_message) return err('MESSAGE_NOT_FOUND')

  type Row = { id: number; sender: string | null; body: string; created: string }
  const zeilen = (rows: Row[], reportedID: number): ReportContextMessage[] =>
    rows.map((r) => ({ sender: r.sender, body: r.body, created: r.created, reported: r.id === reportedID }))

  // The report stores the time cut to milliseconds (it passed through a JavaScript date): search that millisecond
  const channelMessage = await pgPool.query<{ id: number; channel: string }>(
    `SELECT m.id, m.channel FROM channel_messages m JOIN reports r ON r.userid = m.sender AND m.created >= r.message_created AND m.created < r.message_created + INTERVAL '1 millisecond'
    WHERE r.id = $1 ORDER BY (m.body = r.message) DESC, m.id LIMIT 1;`,
    [reportID]
  )
  if (channelMessage.rowCount === 1) {
    const { id, channel } = channelMessage.rows[0]
    return ok(await channelContext(pgPool, id, channel))
  }

  const chatMessage = await pgPool.query<{ id: number; chatid: number; group_chat: boolean; group_name: string | null }>(
    `SELECT m.id, m.chatid, c.group_chat, c.group_name FROM chat_messages m JOIN chats c ON c.id = m.chatid
    JOIN reports r ON r.userid = m.sender AND m.created >= r.message_created AND m.created < r.message_created + INTERVAL '1 millisecond'
    WHERE r.id = $1 ORDER BY (m.body = r.message) DESC, m.id LIMIT 1;`,
    [reportID]
  )
  if (chatMessage.rowCount !== 1) return err('MESSAGE_NOT_FOUND')
  const { id, chatid, group_chat, group_name } = chatMessage.rows[0]
  const query = (op: string, order: string, limit: number) =>
    pgPool.query<Row>(
      `SELECT m.id, u.username AS sender, m.body, m.created FROM chat_messages m LEFT JOIN users u ON u.id = m.sender
      WHERE m.chatid = $1 AND m.id ${op} $2 ORDER BY m.id ${order} LIMIT $3;`,
      [chatid, id, limit + 1]
    )
  const [before, after, members] = await Promise.all([
    query('<', 'DESC', contextBefore),
    query('>=', 'ASC', contextAfter + 1),
    pgPool.query<{ username: string }>('SELECT u.username FROM users_to_chats utc JOIN users u ON u.id = utc.userid WHERE utc.chatid = $1 ORDER BY u.username;', [chatid]),
  ])
  return ok({
    place: { type: 'chat', group: group_chat, groupName: group_name, members: members.rows.map((m) => m.username) },
    messages: zeilen([...before.rows.slice(0, contextBefore).reverse(), ...after.rows.slice(0, contextAfter + 1)], id),
    moreBefore: before.rows.length > contextBefore,
    moreAfter: after.rows.length > contextAfter + 1,
  })
}

/** Where a channel message was written: game chat, waiting room or a public channel. */
function placeOfChannel(channel: string): ReportContextPlace {
  const game = /^g-(\d+)$/.exec(channel)
  if (game != null) return { type: 'game', gameID: Number.parseInt(game[1]) }
  return /^w-\d+$/.test(channel) ? { type: 'waiting' } : { type: 'channel', channel }
}

/** The messages around one channel message (public, waiting room or game chat). */
async function channelContext(pgPool: pg.Pool, id: number, channel: string): Promise<ReportContext> {
  type Row = { id: number; sender: string | null; body: string; created: string }
  const query = (op: string, order: string, limit: number) =>
    pgPool.query<Row>(
      `SELECT m.id, u.username AS sender, m.body, m.created FROM channel_messages m LEFT JOIN users u ON u.id = m.sender
      WHERE m.channel = $1 AND m.id ${op} $2 ORDER BY m.id ${order} LIMIT $3;`,
      [channel, id, limit + 1]
    )
  const [before, after] = await Promise.all([query('<', 'DESC', contextBefore), query('>=', 'ASC', contextAfter + 1)])
  const rows = [...before.rows.slice(0, contextBefore).reverse(), ...after.rows.slice(0, contextAfter + 1)]
  return {
    place: placeOfChannel(channel),
    messages: rows.map((r) => ({ sender: r.sender, body: r.body, created: r.created, reported: r.id === id })),
    moreBefore: before.rows.length > contextBefore,
    moreAfter: after.rows.length > contextAfter + 1,
  }
}

export const recentMessagesDays = 14
export const recentMessagesLimit = 30

/**
 * For a report without a message (made from the profile): the last messages of the reported user in public
 * channels, waiting rooms and game chats from the days before the report, newest first.
 * Private and group chats (chat_messages) are never read here: moderators see those only when a message
 * from them was reported directly.
 */
export async function getRecentMessages(pgPool: pg.Pool, reportID: number): Promise<Result<RecentMessages, 'REPORT_NOT_FOUND'>> {
  const report = await pgPool.query<{ userid: number; created: Date }>('SELECT userid, created FROM reports WHERE id = $1;', [reportID])
  if (report.rowCount !== 1) return err('REPORT_NOT_FOUND')
  const { userid, created } = report.rows[0]
  const res = await pgPool.query<{ id: number; channel: string; body: string; created: string }>(
    `SELECT id, channel, body, created FROM channel_messages
    WHERE sender = $1 AND created <= $2 AND created > $2 - make_interval(days => $3) ORDER BY id DESC LIMIT $4;`,
    [userid, created, recentMessagesDays, recentMessagesLimit + 1]
  )
  return ok({
    messages: res.rows.slice(0, recentMessagesLimit).map((r) => ({ id: r.id, place: placeOfChannel(r.channel), body: r.body, created: r.created })),
    more: res.rows.length > recentMessagesLimit,
    since: new Date(created.getTime() - recentMessagesDays * 24 * 60 * 60 * 1000).toISOString(),
  })
}

/**
 * The chat around one of the messages from getRecentMessages. Only messages of the reported user from that
 * time can be opened, so a moderator cannot look into other channel messages by their ID.
 */
export async function getRecentMessageContext(pgPool: pg.Pool, reportID: number, messageID: number): Promise<Result<ReportContext, 'REPORT_NOT_FOUND' | 'MESSAGE_NOT_FOUND'>> {
  const report = await pgPool.query<{ userid: number; created: Date }>('SELECT userid, created FROM reports WHERE id = $1;', [reportID])
  if (report.rowCount !== 1) return err('REPORT_NOT_FOUND')
  const { userid, created } = report.rows[0]
  const message = await pgPool.query<{ channel: string }>(
    `SELECT channel FROM channel_messages WHERE id = $1 AND sender = $2 AND created <= $3 AND created > $3 - make_interval(days => $4);`,
    [messageID, userid, created, recentMessagesDays]
  )
  if (message.rowCount !== 1) return err('MESSAGE_NOT_FOUND')
  return ok(await channelContext(pgPool, messageID, message.rows[0].channel))
}

/** Marks all open reports of a user as handled. */
export async function closeReports(pgPool: pg.Pool, userID: number, moderatorID: number): Promise<void> {
  await pgPool.query('UPDATE reports SET handled = NOW(), handledbyuserid = $2 WHERE userid = $1 AND handled IS NULL;', [userID, moderatorID])
}

export type ModerationActionError = 'USER_NOT_FOUND' | 'COULD_NOT_BLOCK'

/**
 * Blocks a user for some days: no chat, no channel messages, no new picture or profile text.
 * Optionally resets picture and profile text. Closes the open reports of the user.
 */
export async function blockUser(
  pgPool: pg.Pool,
  moderatorID: number,
  username: string,
  days: number,
  reason: string,
  resetProfile: boolean,
  playBlocked = false
): Promise<Result<number, ModerationActionError>> {
  const user = await getUser(pgPool, { username })
  if (user.isErr()) return err('USER_NOT_FOUND')

  if (resetProfile) {
    await selectRandomProfilePicture(pgPool, user.value.id)
    await editUserDescription(pgPool, user.value.id, '')
  }

  const until = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString()
  const res = await setModerationData(pgPool, user.value.id, user.value.email, reason, until, moderatorID, playBlocked)
  if (res.isErr()) return err('COULD_NOT_BLOCK')

  await closeReports(pgPool, user.value.id, moderatorID)
  return ok(user.value.id)
}

/** Lifts all running blocks of a user and closes the open reports. */
export async function unblockUser(pgPool: pg.Pool, moderatorID: number, username: string): Promise<Result<number, ModerationActionError>> {
  const user = await getUser(pgPool, { username })
  if (user.isErr()) return err('USER_NOT_FOUND')
  await resetModerationDataOfUser(pgPool, user.value.id)
  await closeReports(pgPool, user.value.id, moderatorID)
  return ok(user.value.id)
}

/** Closes the open reports of a user without action. */
export async function dismissReports(pgPool: pg.Pool, moderatorID: number, username: string): Promise<Result<number, ModerationActionError>> {
  const user = await getUser(pgPool, { username })
  if (user.isErr()) return err('USER_NOT_FOUND')
  await closeReports(pgPool, user.value.id, moderatorID)
  return ok(user.value.id)
}

export async function getModerators(pgPool: pg.Pool): Promise<string[]> {
  const res = await pgPool.query<{ username: string }>('SELECT username FROM users WHERE moderator ORDER BY username;')
  return res.rows.map((r) => r.username)
}

export async function setModerator(pgPool: pg.Pool, username: string, moderator: boolean): Promise<Result<number, 'USER_NOT_FOUND'>> {
  const res = await pgPool.query<{ id: number }>('UPDATE users SET moderator = $2 WHERE username = $1 RETURNING id;', [username, moderator])
  if (res.rowCount !== 1) return err('USER_NOT_FOUND')
  return ok(res.rows[0].id)
}
