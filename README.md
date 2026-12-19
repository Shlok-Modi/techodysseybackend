# Tech Odyssey 2027: registration platform

Express + TypeScript API, PostgreSQL (Neon) via Drizzle, and plain-HTML front-end served by the same server
(so there is no CORS to configure and cookies just work).

## Run it locally
1. `npm install`
2. Create a free Neon project, copy the connection string.
3. `cp .env.example .env` and fill in `DATABASE_URL`, `JWT_SECRET` (long random string), `ALLOWED_EMAIL_DOMAIN`, `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`.
4. `npm run db:push` creates the tables. `npm run db:seed` adds the six factions, the six proposed events (CLOSED, no dates or prizes) and your super admin.
5. `npm run dev`, then open http://localhost:3000
   - Students: `/` (landing) → `/register.html`
   - Staff: `/admin.html` (sign in with the seeded admin, then fill in event details and tick "Registration open")
6. `npm test` runs 123 end-to-end checks against the database set in `DATABASE_URL`. It wipes student users, registrations and events whose code starts with T, so point it at a throwaway database, never the live one.

## Deploy
Render/Railway/Fly: build command `npm install && npm run db:push`, start command `npm start`, set the same env vars plus `NODE_ENV=production`.
Run `npm run db:push` and `npm run db:seed` once against the Neon database. Use HTTPS (the session cookie is Secure in production). Also set `PUBLIC_URL` (required in production).

## What is built
Sign up / log in (college-domain check, bcrypt, httpOnly cookie), events catalogue with filters, individual and team registration,
unique IDs (TO27-HACK-0001), capacity + waitlist, duplicate and team-clash prevention, My registrations, cancel,
admin: create/edit events, search/filter registrations, change status, CSV export, stats, audit log.
Registration runs in one transaction with a row lock on the event, so the last seat cannot be double-booked.

## Event pass + gate check-in
- Students: My registrations → **View event pass** (only for CONFIRMED registrations). Download as image or print/save as PDF. Every team member gets their own pass.
- QR holds a signed link to `/verify.html`. Staff (Event Coordinator / Registration Manager / Super Admin) scan it with the phone camera or the in-page scanner and press **Check in**. A second scan is flagged as already checked in.
- Set `PUBLIC_URL` (your live site address) in the environment so the QR points to the live site, not localhost.
- After updating the code run `npm run db:push` once (adds the `check_ins` table).

## Team invites
- The team leader registers with teammate emails; each gets an emailed invite. Teammates are **not** on the team until they sign in and press Accept (My registrations). Invitees without an account can sign up with that email first.
- Leader can add, resend (once a minute) and revoke invites under My registrations. Team size limit counts members plus pending invites.
- Accept is refused if the person is already in another team or registered individually for that event (cancel first), is unverified, or registration has closed. Cancelling the team deletes its invites.
- After updating the code run `npm run db:push` (adds the `team_invites` table).

## Security notes
- **Required settings:** `JWT_SECRET` must be 32+ random characters (the app refuses to start otherwise). In production `PUBLIC_URL` must be your https address (emailed links and QR codes are built from it, never from the request's Host header). Set `TRUST_PROXY` to the number of proxies in front of the app if it is not 1.
- **Passwords:** 10+ characters, common and personal passwords refused, stored with scrypt (old bcrypt hashes are upgraded on next login). Staff: use 12+ characters.
- **Sessions:** random cookie (`SameSite=Strict`, `HttpOnly`, `__Host-` + `Secure` in production), stored hashed in the database, revoked on logout and password reset, max 8 per account, 7-day life.
- **Rate limits** are kept in Postgres (shared across instances): per IP on auth, per account on failed logins, per address on emails, per user on registrations and invites.
- **CSP** allows scripts only from this site (no inline scripts), no framing, camera only for the gate scanner page. Keep all page scripts in `public/*.js`.
- After updating run `npm install` and `npm run db:push` (adds `sessions` and `rate_limits`). Everyone is signed out once, because sessions moved from JWT to the database.
- Not covered: two-factor login for staff, CAPTCHA on sign-up, and automatic breach-password checks. Consider them before a public launch.

## Email (verification, confirmations, password reset)
- Students must click the link emailed at sign-up before they can register (teammates must be verified too).
- Emails sent: verify link (24h), password reset link (1h, signs out old sessions), registration confirmation, and "you're confirmed / not accepted" when an admin changes a status.
- Set `SMTP_*` and `MAIL_FROM` in `.env`. Easiest: a Gmail account with 2-step verification, then Google Account > Security > App passwords (use `smtp.gmail.com`, port 465). Gmail allows roughly 500 mails/day; for more use Brevo/Resend SMTP.
- If `SMTP_HOST` is empty, emails are printed in the server console instead, so you can still click links while developing.
- After updating the code run `npm install` and `npm run db:push` (adds verification columns and the `auth_tokens` table). Existing student accounts will need to verify their email.

## Not built yet (be aware before going live)
- Google sign-in.
- Waitlist promotion is manual (admin changes status).
- Leaderboard/scoring, announcements, schedule, sponsors, certificates, role-specific admin screens (roles are enforced by the API).
- Receipt is browser print; PDF generation later.

## Deploy on Vercel (alternative to Render)
Vercel runs the Express app as one serverless function and serves `public/` from its CDN. No build command is needed.
1. Push to GitHub, import the repo at vercel.com/new (framework is detected as Express).
2. Add env vars: `DATABASE_URL` (use Neon's **pooled** string, host contains `-pooler`), `JWT_SECRET`, `ALLOWED_EMAIL_DOMAIN`.
3. Run `npm run db:push` and `npm run db:seed` from your laptop (not on Vercel).
