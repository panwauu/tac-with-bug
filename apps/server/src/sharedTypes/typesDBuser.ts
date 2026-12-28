export type UserIdentifier =
  | {
      username?: string
      email?: string
      id: number
    }
  | {
      username?: string
      email: string
      id?: number
    }
  | {
      username: string
      email?: string
      id?: number
    }

export interface User {
  id: number
  username: string
  email: string
  password: string
  registered: string
  lastlogin: string
  activated: boolean
  token: string
  locale: string
  colorBlindnessFlag: boolean
  userDescription: string
  gameDefaultPositions: [number, number]
  admin: boolean
  moderator: boolean
  blockedByModerationUntil: string | null
  /** Set when a running block also keeps the user from playing */
  blockedFromPlayingUntil: string | null
  /** Reason of the longest running block, only ever sent to the user himself */
  blockedByModerationReason: string | null
  prefersDarkMode: boolean | null
}

export interface ModerationData {
  id: number
  email: string | null
  userid: number | null
  blockeduntil: string
  reason: string | null
  insertedByUserId: number
  playBlocked: boolean
}
