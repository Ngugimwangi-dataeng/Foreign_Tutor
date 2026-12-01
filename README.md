# LughaSmart Tutor System

## Run Locally

**Prerequisites:** Node.js, Python 3, and PostgreSQL


1. Install dependencies:
   `npm install`
2. Copy `.env.example` to `.env`, set `LUGHA_DATABASE_URL`, `DATABASE_URL`, and a unique `AUTH_SESSION_SECRET` (at least 32 bytes). Set `PAYSTACK_SECRET_KEY` and the tutor seed credentials before provisioning production accounts. Startup refuses to continue if it detects an old placeholder/default tutor hash until you provide replacement credentials.
3. Install the main API's Python dependencies:
   `python3 -m pip install -r backend/requirements.txt`
4. Run the app:
   `npm run dev`

The Node gateway and Python API use the PostgreSQL database configured by `LUGHA_DATABASE_URL`. Apply `schema.sql` to that database before starting the API; startup verifies the canonical tables and does not create the old legacy schema. Django uses `DATABASE_URL` and can use a separate database. The old `backend/lughasmart.db` remains a backup; its legacy schema is incompatible with `schema.sql`, so the SQLite importer intentionally refuses to copy it rather than risk partial or misleading records.

## Production Node Install

Build while development dependencies are installed, then keep only runtime dependencies on the production host:

```sh
npm ci
npm run build
NODE_ENV=production npm prune --omit=dev
npm start
```

The gateway runs Django `collectstatic --noinput` before starting Gunicorn so WhiteNoise's static manifest exists on clean deployments.

`node_modules` contains the installed packages Node resolves when running or building the app. npm's download cache is not a substitute: Node does not load packages from that cache. The production-only install can be restored from `package-lock.json`; build and type-check commands require development dependencies.

The Django seed command no longer grants demo paid access and removes the known `DEMO-MPESA-QK8820` record when rerun against a database seeded by an older version.

## Applying `schema.sql`

Set `LUGHA_DATABASE_URL` to the API PostgreSQL connection URL, then apply `schema.sql` to that database:

```sh
psql "$LUGHA_DATABASE_URL" -v ON_ERROR_STOP=1 -f schema.sql
```

Run that command from a shell where `LUGHA_DATABASE_URL` is set. `.env` files are loaded by the app and ignored by Git; do not source them as shell scripts or put credentials in `schema.sql`.
