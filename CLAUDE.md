# Working in this repo (read first)

The Node/Express and PostgreSQL server behind MyAssistant, a voice-first
personal assistant. The app is `myassistant-flutter`. Users name their own
assistant: never hardcode a name.

**Plans and the current to-do list: `docs/README.md`.** Update it when you
finish an item. Layout, install and run steps are in `README.md`.

## Branches and deployment

- **A push to `production` deploys the live server**
  (`.github/workflows/ci.yml`, then `deploy.sh`: backup, swap image, health
  check, rollback). Other branches do not deploy.
- Work on a short-lived branch from `origin/production`, then open a pull
  request. Never force-push a shared branch.
- Claude: push to `production` or `development`, merge a pull request, or
  change the live server only when the owner asks for it in that session.
- Live is `https://api.myassistantapp.tech`; `GET /health` returns the
  deployed commit. Server details: `deploy/docker-vps/README.md`.

## Secrets: this repo is public

Never commit `.env`, `firebase-adminsdk.json`, keys or tokens. A committed
secret must be rotated, not just deleted. Do not write ways to abuse the
service in the docs.

## Checks before pushing

- `npm test`, then the suites for what you changed, against a **throwaway**
  database: `DATABASE_URL=... npm run test:<suite>`.
- `npm run test:all` runs everything, as CI does.
- Some suites read the app's source from `../myassistant-flutter`; set
  `APP_DIR` if it is elsewhere.
- `npm run test:production` uses production's settings. If you changed the
  tool list or `/ai/config` on purpose, run it with `UPDATE_SNAPSHOT=1` and
  commit the diff.
- A new server setting goes in `deploy/docker-vps/production.flags` (name
  only for secrets) in the same pull request.

## Easy to get wrong

- **A new table with a `user_id`** must be listed in `USER_TABLES`
  (`src/routes/privacy.js`) and added to `ensureEveryTable()` in
  `scripts/erase-test.js` and `scripts/e2e-g5-security-privacy-test.js`.
  `test:erase` fails until it is.
- **Tables migrate themselves** in each `src/<feature>/store.js`.
- **Server-side AI goes through `src/services/ai/`**, so the daily spend
  limits (`src/ops/budget.js`) see it.
- **Fetch user-supplied addresses** only with `src/services/safeFetch.js`.
- **Professions**: the server enforces which tools a persona may use; the
  app only hides screens.
- `sweep()` results in `src/proactive/scheduler.js` are read by position:
  append new sweeps at the end.
- Voice tools live in `src/tools/builtins.<family>.js` and are registered, in order, by `src/tools/builtins.js`.
- Never set `RIDES_TEST_PROVIDER` or `ORDERS_TEST_PROVIDER` on production.
