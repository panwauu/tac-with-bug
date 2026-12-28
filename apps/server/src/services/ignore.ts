import type pg from 'pg'
import { Result, err, ok } from 'neverthrow'
import { getUser } from './user'

/** The users that a user hides, by name, sorted. */
export async function getIgnoredUsernames(pgPool: pg.Pool, userID: number): Promise<string[]> {
  const res = await pgPool.query<{ username: string }>(
    'SELECT users.username FROM user_ignores JOIN users ON users.id = user_ignores.ignoreduserid WHERE user_ignores.userid = $1 ORDER BY users.username;',
    [userID]
  )
  return res.rows.map((r) => r.username)
}

export type SetIgnoredError = 'USER_NOT_FOUND' | 'SELF_IGNORE'

/** Hides another user (ignore = true) or shows him again. Returns the updated list. */
export async function setIgnored(pgPool: pg.Pool, userID: number, username: string, ignore: boolean): Promise<Result<string[], SetIgnoredError>> {
  const user = await getUser(pgPool, { username })
  if (user.isErr()) return err('USER_NOT_FOUND')
  if (user.value.id === userID) return err('SELF_IGNORE')

  if (ignore) {
    await pgPool.query('INSERT INTO user_ignores (userid, ignoreduserid) VALUES ($1, $2) ON CONFLICT DO NOTHING;', [userID, user.value.id])
  } else {
    await pgPool.query('DELETE FROM user_ignores WHERE userid = $1 AND ignoreduserid = $2;', [userID, user.value.id])
  }
  return ok(await getIgnoredUsernames(pgPool, userID))
}

/** Whether one of the users hides the given user. */
export async function isIgnoredByAny(pgPool: pg.Pool, userIDs: number[], ignoredUserID: number): Promise<boolean> {
  const res = await pgPool.query('SELECT 1 FROM user_ignores WHERE userid = ANY($1::int[]) AND ignoreduserid = $2 LIMIT 1;', [userIDs, ignoredUserID])
  return (res.rowCount ?? 0) > 0
}
