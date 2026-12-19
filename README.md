# LughaSmart Tutor System

For a complete system explanation, architecture, database model, API inventory, security model, payment flow, and operations guide, see [PROJECT_DOCUMENTATION.md](PROJECT_DOCUMENTATION.md).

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

## Initial Admin Provisioning

The API does not create an administrator automatically at startup. After applying `schema.sql`, set `SEED_TUTOR_NAME`, `SEED_TUTOR_EMAIL`, `SEED_TUTOR_PASSWORD` (16+ characters), and a non-default six-digit `SEED_TUTOR_PIN` in the deployment environment, then run `python -m backend.bootstrap_admin` once against the same `LUGHA_DATABASE_URL` used by the API. The command creates a tutor administrator only if no tutor administrator exists and the email is unused; it stores password and PIN hashes. It refuses to modify an existing account. On Render, run it from the service shell after deployment, and do not paste secret values into chat or logs.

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

## Course Subscriptions and Attendance

The React app's Paystack checkout is verified by the Python API using the server-side `PAYSTACK_SECRET_KEY`. The API reads the price from the selected course, records the payment, and activates access only after Paystack confirms the reference, KES amount, currency, and payment channel. Do not expose the secret key in frontend code. `PAYSTACK_CALLBACK_URL` is optional.

A monthly pass applies to one selected course for 30 days. It is a one-time upfront payment with manual renewal; renewal adds another 30-day period after any remaining time. Students can access only courses with a completed, unexpired enrollment. Tutors mark attendance after completing the scheduled session. Each paid monthly period includes one make-up request when the tutor records an absence; tutor-cancelled sessions should be cancelled and rescheduled separately.

The app controls which course materials and class links it displays, but Jitsi room URLs still depend on Jitsi's own room-access controls. Configure authenticated/private Jitsi rooms if direct-link sharing must also be prevented.

## Temporary Student Test Access

Create the test student through the normal student sign-up flow. A tutor administrator can then open **Admin & Security**, confirm the account belongs to the tester, and grant test access. Signup email ownership is not verified automatically. Only one student test account can be active at a time; it receives access to all current adult and children’s courses, including live-session links, and appears in the tutor’s student roster. Test access is marked in the database, excluded from financial reports, and can be removed from the same screen after testing. No test-account email or password is stored in application source code.

## Tutor Credential Resets

In **Admin & Security**, an authenticated tutor administrator can change their own or another tutor’s password and/or generate a new random six-digit security PIN. The administrator must re-enter their current password and PIN. Replacement passwords must be at least 12 characters; generated PINs are shown once and stored only as hashes. Credential changes invalidate existing sessions for the selected tutor. Share replacement credentials with the account holder through a secure channel.

## Tutor Audio and PDF Uploads

Tutors can upload PDF notes and MP3, WAV, OGG, or M4A audio from the tutor workspace. Files are streamed to private local storage at `backend/private_media/` by default; set `LUGHA_PRIVATE_MEDIA_DIR` to a persistent mounted directory in production. The application does not impose a per-file size cap, but available disk space and hosting, proxy, or network request limits still apply.

## Children’s Word Games

Tutors can create course-specific vocabulary games in the tutor workspace under **Children’s Word Games**. Add up to 30 target-language words per course, their English meanings, optional clues, and pronunciation language codes such as `sw-KE` or `fr-FR`. A tutor recording is optional: upload it as an audio resource for the same course, then select that recording for the word; otherwise, the game uses the student’s browser speech voice. Only students with active access to a children’s course can play its game. Completed rounds are saved and appear in tutor activity reports.

## Applying `schema.sql`

Set `LUGHA_DATABASE_URL` to the API PostgreSQL connection URL, then apply `schema.sql` to that database:

```sh
psql "$LUGHA_DATABASE_URL" -v ON_ERROR_STOP=1 -f schema.sql
```

Run that command from a shell where `LUGHA_DATABASE_URL` is set. `.env` files are loaded by the app and ignored by Git; do not source them as shell scripts or put credentials in `schema.sql`.
