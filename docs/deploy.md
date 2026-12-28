# Deployment to Heroku

This is the runbook for releasing Tac-With-Bug: getting `development` into
`main`, the automatic version bump, the manual deploy to Heroku and the
database migration that goes with it.

Commit and versioning rules are described in
[commits-and-versioning.md](./commits-and-versioning.md); this document only
repeats what matters on release day.

## Overview

| Step | What                                                        | Where                      |
| ---- | ----------------------------------------------------------- | -------------------------- |
| 1    | Check what the release contains (bump type, SQL)            | local                      |
| 2    | Back up the production database                             | Heroku CLI                 |
| 3    | Apply the additive part of `changes.sql`, clean the file up | Heroku CLI + `development` |
| 4    | Release PR `development` → `main`, merge when green         | GitHub                     |
| 5    | Wait for the version bump (`v*` tag)                        | GitHub Actions, automatic  |
| 6    | Run the workflow "Deploy to Heroku" on `main`               | GitHub Actions, manual     |
| 7    | Verify the live site                                        | browser / Heroku CLI       |
| 8    | Apply the `DROP` part of `changes.sql`, empty the file      | Heroku CLI + `development` |
| 9    | Merge `main` back into `development`                        | local                      |

Releases without schema changes skip steps 2, 3 and 8.

Nothing is deployed automatically. A merge into `main` only bumps the version;
production changes when somebody starts the deploy workflow.

## Prerequisites

- Heroku CLI, logged in (`heroku login`) with access to the app
  `tac-with-bug-eu`.
- `psql` on the machine (the Heroku CLI uses it for `pg:psql`).
- Permission to merge into `main` and to run workflows in the GitHub
  repository.

The commands below use the app name from
[compareSchemata.sh](../apps/server/src/dbUtils/compareSchemata.sh). The deploy
workflow takes the app from the repository secret `HEROKU_APP_NAME`.

## 1. Check what the release contains

```bash
git fetch origin
```

```bash
git log --oneline origin/main..origin/development
```

```bash
git diff origin/main origin/development -- apps/server/src/dbUtils
```

- **Bump type.** The commit subjects in that range decide the next version:
  one `feat`/`minor` anywhere gives a minor bump, `major`/`BREAKING CHANGE` a
  major bump, everything else a patch bump. A wrong keyword cannot be fixed
  after the merge, so look now.
- **Schema changes.** If `changes.sql` is not empty, this release needs the
  database steps below.

## 2. Back up the production database

Mandatory before every migration, also for a single `ADD COLUMN`.

```bash
heroku pg:backups:capture -a tac-with-bug-eu
```

```bash
heroku pg:backups -a tac-with-bug-eu
```

Note the backup id (`b123`). Restoring replaces the whole production database
with the state of the backup — everything written since is lost:

```bash
heroku pg:backups:restore b123 DATABASE_URL -a tac-with-bug-eu
```

## 3. Database migration before the deploy

### How schema changes are tracked

There are no migration files and the server does not migrate on start. Two
files in [apps/server/src/dbUtils](../apps/server/src/dbUtils) describe the
schema:

| File              | Meaning                                                                     |
| ----------------- | --------------------------------------------------------------------------- |
| `init_db_tac.sql` | The complete target schema. Local and test databases are created from it.   |
| `changes.sql`     | The statements production still needs to get from its schema to the target. |

A pull request with a schema change edits both. The workflow
[databaseConsistency.yml](../.github/workflows/databaseConsistency.yml) runs on
every pull request and checks:

```
production schema + changes.sql  ==  init_db_tac.sql
```

It dumps the production schema with `pg_dump -s`, applies `changes.sql` to that
copy and compares the result with a database built from `init_db_tac.sql`
(`pg-diff`). Production itself is only read. If the check is red, it prints the
SQL that is missing from `changes.sql`.

Rules for `changes.sql`:

- Every statement can be run twice (`IF NOT EXISTS`, `IF EXISTS`,
  `DROP CONSTRAINT IF EXISTS` before `ADD CONSTRAINT`).
- A comment above each block says which feature needs it.
- Statements that run before the deploy must not break the release that is
  still live: new columns are nullable or have a `DEFAULT`, new tables are
  simply unused.
- Statements that remove something (`DROP TABLE`, `DROP COLUMN`, tighter
  constraints) go to the end of the file under the line `-- AFTER DEPLOY`. The
  old release still reads those tables and columns, so they may only go after
  the new release is live.
- Start the file with `\set ON_ERROR_STOP on`. Without it `psql` continues
  after a failed statement.

Example:

```sql
\set ON_ERROR_STOP on

-- Users hide other users (ignore:list, ignore:set)
CREATE TABLE IF NOT EXISTS user_ignores (...);

-- AFTER DEPLOY
-- The old tutorial is replaced by the training in the browser
DROP TABLE IF EXISTS tutorials;
```

### Optional: rehearse on a copy of production

[dbDump.sh](../apps/server/src/dbUtils/dbDump.sh) restores a production dump
into the local database `tac` (which it drops first), anonymises it and applies
`changes.sql`. The dump contains real user data: keep it local, `*.dump` is
ignored by git.

```bash
heroku pg:backups:download -a tac-with-bug-eu -o apps/server/src/dbUtils/tac.dump
```

```bash
cd apps/server/src/dbUtils && ./dbDump.sh -u <your TWB username>
```

### Apply the additive part

If the file has no `-- AFTER DEPLOY` section, run it as a whole:

```bash
heroku pg:psql -a tac-with-bug-eu -f apps/server/src/dbUtils/changes.sql
```

If it has one, run everything above that line:

```bash
sed '/^-- AFTER DEPLOY/,$d' apps/server/src/dbUtils/changes.sql > /tmp/before-deploy.sql
```

```bash
heroku pg:psql -a tac-with-bug-eu -f /tmp/before-deploy.sql
```

Read the output: every statement must report success (`CREATE TABLE`,
`ALTER TABLE`, …), a `NOTICE … already exists, skipping` is fine.

### Clean up `changes.sql`

Delete the statements that were just applied from `changes.sql`, so that only
the `-- AFTER DEPLOY` section remains (or the file is empty), then commit and
push that to `development`:

```bash
git commit -m "Remove applied SQL from changes.sql" apps/server/src/dbUtils/changes.sql
```

The cleanup is more than tidiness: with the applied statements gone, a green
`databaseConsistency` check on the release PR proves that production really has
the new schema.

## 4. Release pull request `development` → `main`

1. Open a pull request with base `main` and compare `development`.
2. Wait for both workflows:
   - [build.yml](../.github/workflows/build.yml): lint, format, build, locale
     files, unit tests, Playwright e2e tests.
   - [databaseConsistency.yml](../.github/workflows/databaseConsistency.yml):
     see above.
3. Merge with **"Create a merge commit"**. Do not squash or rebase:
   `development` lives on, and the bump job reads the individual commit
   subjects.

Never push to `main` directly, never edit the `version` field and never create
`v*` tags by hand.

## 5. Version bump (automatic)

The merge is a push to `main` and starts
[bump.yml](../.github/workflows/bump.yml). It writes the new version into the
root `package.json`, commits `CI: bumps version to vX.Y.Z` to `main` and pushes
the tag `vX.Y.Z`.

Wait until the workflow "Bump Version" is finished and the head of `main` is
the bump commit. Deploying earlier ships the old version number: the server
reads the version from the root `package.json` and the client gets it baked in
at build time.

```bash
git fetch origin --tags --force
```

```bash
git log -1 --format='%h %s' origin/main
```

## 6. Deploy to Heroku

GitHub → Actions → **Deploy to Heroku** → _Run workflow_ → branch `main`.

[deploy.yml](../.github/workflows/deploy.yml) then:

1. checks out the selected ref,
2. copies the tree without `.git` into a fresh repository with a single commit
   and force-pushes it to the Heroku git remote of the app. Heroku therefore
   has no history; the record of what is live is the `deployed` tag on GitHub,
3. moves the tag `deployed` to the deployed commit,
4. waits 10 seconds and requests `https://game.tac-with-bug.org/`.

The push triggers the build on Heroku and blocks until it is done:

- dependencies are installed, including dev dependencies,
- the root script `npm run build` runs `turbo run build`: `packages/core`, then
  the server (tsoa routes and OpenAPI spec, generated client, `tsc`), then the
  client, which vite writes into `apps/server/public`,
- the [Procfile](../Procfile) starts
  `web: node apps/server/dist/entrypoints/index.js`, which serves API,
  websockets and the built client from one dyno.

If the build fails, the push is rejected, the workflow is red and the previous
release keeps running.

Things to know before pressing the button:

- **The dyno restarts.** All socket connections drop and the clients reconnect.
  Pick a quiet time and avoid running tournament rounds.
- **Open browser tabs keep the old client.** They show the version mismatch
  toast until they are reloaded.
- **New config vars first.** If the release reads a new environment variable,
  set it before deploying (this restarts the dyno as well):

  ```bash
  heroku config:set NAME=value -a tac-with-bug-eu
  ```

- **Only this one app is deployed.** An AI service running as a second Heroku
  app (`KI_DIENST=1`, see [README.md](../README.md)) is not touched by the
  workflow.

## 7. Verify

- The workflow run is green.
- `https://game.tac-with-bug.org/` loads and login works.
- The server reports the new version:

  ```bash
  curl https://game.tac-with-bug.org/gameApi/getServerVersion
  ```

- The log shows `Server (version X.Y.Z) started on port …` and no errors:

  ```bash
  heroku logs --tail -a tac-with-bug-eu
  ```

- Try the feature that needed the schema change.

## 8. Database migration after the deploy

Only when the new release is confirmed good — after this step a rollback to the
previous release no longer works. `changes.sql` now only contains the
`-- AFTER DEPLOY` section:

```bash
heroku pg:psql -a tac-with-bug-eu -f apps/server/src/dbUtils/changes.sql
```

Then empty `changes.sql`, commit and push it to `development`:

```bash
git commit -m "Remove applied SQL from changes.sql" apps/server/src/dbUtils/changes.sql
```

To confirm that production now equals `init_db_tac.sql`, run the workflow
"Check database consistency" manually on `development` (Actions → _Run
workflow_), or wait for the next pull request.

## 9. Merge `main` back into `development`

The bump commit only exists on `main`. Bring it back so that `development`
shows the released version:

```bash
git switch development && git pull && git merge origin/main && git push
```

The `deployed` tag is moved on every deploy, so a plain `git fetch` keeps the
old position. Update it with:

```bash
git fetch origin --tags --force
```

## Rollback

**Code.** Either let Heroku switch back to the previous release:

```bash
heroku releases -a tac-with-bug-eu
```

```bash
heroku rollback v123 -a tac-with-bug-eu
```

or run "Deploy to Heroku" again and choose an older `v*` tag instead of `main`
in _Run workflow_. The second way also moves the `deployed` tag;
`heroku rollback` does not.

**Database.** A code rollback does not touch the database. That is why the
additive statements have to be compatible with the previous release and the
`DROP` statements wait until step 8: until then the old release runs fine on
the new schema. Restoring the backup from step 2 is the last resort, because it
discards everything players did since.

## Reference

### Tags

| Tag        | Meaning                                  | Set by       |
| ---------- | ---------------------------------------- | ------------ |
| `vX.Y.Z`   | A released version on `main`             | `bump.yml`   |
| `deployed` | The commit that is running in production | `deploy.yml` |

### GitHub secrets

| Secret             | Used for                                                   |
| ------------------ | ---------------------------------------------------------- |
| `HEROKU_API_KEY`   | Heroku login in `deploy.yml` and `databaseConsistency.yml` |
| `HEROKU_EMAIL`     | Heroku login and author of the deploy commit               |
| `HEROKU_APP_NAME`  | Target app of `deploy.yml`                                 |
| `TAG_GITHUB_TOKEN` | Push of the bump commit and the tags `v*` and `deployed`   |
| `PAYPAL_SECRET`    | Tests in `build.yml`                                       |

### Heroku config vars read by the server

| Variable                                                                     | Purpose                                   |
| ---------------------------------------------------------------------------- | ----------------------------------------- |
| `DATABASE_URL`                                                               | Postgres connection, set by the add-on    |
| `NODE_ENV`                                                                   | Must be `production`                      |
| `PORT`                                                                       | Set by Heroku                             |
| `jwtSecret`                                                                  | Signing of login tokens                   |
| `BASE_URL`                                                                   | Public URL, used in e-mails               |
| `mailAddress`, `mailPassword`                                                | Mail account                              |
| `paypal_Client_ID`, `paypal_Secret`                                          | PayPal API                                |
| `PAYPAL_PLAN_ID_MONTHLY`, `PAYPAL_PLAN_ID_QUATERLY`, `PAYPAL_PLAN_ID_YEARLY` | PayPal subscription plans                 |
| `KI_URL`, `KI_GEHEIMNIS`, `KI_THREADS`, `KI_DIENST`                          | AI service, see [README.md](../README.md) |

The PayPal ids of the client are not config vars: they come from
[apps/client/.env.production](../apps/client/.env.production) at build time.
