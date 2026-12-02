-- A block can also keep the user from playing (FALSE keeps all existing blocks as they are: chat and profile only)
ALTER TABLE moderation ADD COLUMN IF NOT EXISTS play_blocked BOOLEAN NOT NULL DEFAULT FALSE;
