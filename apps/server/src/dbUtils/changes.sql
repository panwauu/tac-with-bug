-- A block can also keep the user from playing (FALSE keeps all existing blocks as they are: chat and profile only)
ALTER TABLE moderation ADD COLUMN IF NOT EXISTS play_blocked BOOLEAN NOT NULL DEFAULT FALSE;

-- Users hide other users (ignore:list, ignore:set)
CREATE TABLE IF NOT EXISTS user_ignores (
  userid INT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  ignoreduserid INT NOT NULL REFERENCES users (id) ON DELETE CASCADE CHECK (ignoreduserid <> userid),
  created timestamptz NOT NULL DEFAULT current_timestamp,
  PRIMARY KEY (userid, ignoreduserid)
);
