# Billfold

Invoicing and light client CRM for freelancers and small agencies. Multi-tenant
from the ground up: every business that signs up gets its own isolated
workspace, with no way for one tenant to see another's data.

![Dashboard](docs/screenshots/02-dashboard.png)

## About this project

Billfold is a personal full-stack engineering project: a working, multi-tenant
SaaS application built solo, end to end (schema design, API, auth, billing
integration, frontend, tests, and CI). Everything described here, including
the multi-tenancy, the test suite, and the security hardening, is real and
exercised by the tests in this repo, not aspirational. The one place it's a
showcase rather than a live product is billing: Stripe runs in test mode (see
[Known limitations](#known-limitations)).

## What it does

- **Clients.** A simple CRM: contacts, notes, and a running list of each
  client's invoices. Editable after creation, not just at signup.
- **Invoices.** Line items, a status flow (draft → sent → paid / overdue /
  void) enforced server-side, sequential per-tenant invoice numbers, a
  generated PDF for each one, and per-invoice currency (a tenant isn't
  limited to billing in one currency).
- **Billing.** The SaaS's own subscription billing, via a real Stripe
  integration (test mode): Free and Pro tenant plans, checkout, and
  webhook-driven plan updates, idempotent against Stripe's at-least-once
  delivery.
- **Dashboard.** Revenue collected, outstanding balance, unpaid invoices and
  recent activity, at a glance, broken out per currency rather than silently
  added together.
- **Roles.** Owner / Admin / Member per tenant, with role-gated actions
  (only an owner or admin can change the subscription).
- Responsive down to a phone-sized screen. The same sidebar, tables, and
  forms adapt rather than falling back to a cut-down mobile view.

## Screenshots

| | |
|---|---|
| ![Clients](docs/screenshots/03-clients.png) | ![Invoices](docs/screenshots/04-invoices.png) |
| ![Invoice detail](docs/screenshots/05-invoice-detail.png) | ![New invoice](docs/screenshots/06-new-invoice.png) |
| ![Generated invoice PDF](docs/screenshots/07-invoice-pdf.png) | ![Billing](docs/screenshots/08-billing.png) |

## Stack

- **Backend:** Node.js, Express, TypeScript, MySQL (`mysql2`), JWT auth,
  Zod validation, PDFKit, Stripe, Helmet (security headers), rate limiting
  and per-account lockout on login
- **Frontend:** React, TypeScript, Vite, React Router
- **Tests:** Vitest + Supertest, run against a real database (not mocked)
- **Linting:** ESLint (typescript-eslint, plus `eslint-plugin-react-hooks` /
  `react-refresh` on the frontend)
- **CI:** GitHub Actions (server tests against a MySQL service container,
  frontend build check)
- **Local dev:** Docker Compose (MySQL + API + web)

## Architecture

A deliberately conventional shape for what this app actually needs: a
monolithic API and a separate single-page frontend, one shared MySQL
database, no message queue or microservices. The interesting engineering is
in how carefully the tenant boundary and the data-integrity edges are
enforced within that shape, not in the shape itself (see
[Known limitations](#known-limitations) for where this would need to change
to scale past that).

```
  ┌────────────────┐        ┌──────────────────────────────┐        ┌─────────────┐
  │ Browser         │  JWT  │ Express API (server/src)        │  SQL  │ MySQL        │
  │ (React SPA)     │──────▶│  1. requireAuth: token → tenantId│──────▶│ every query  │
  │ web/src/*       │◀──────│  2. Zod: validate the request    │◀──────│ WHERE        │
  └────────────────┘  JSON  │  3. routes/*.ts: query scoped to │  rows │ tenant_id = ?│
                             │     req.auth.tenantId, never a   │       └─────────────┘
                             │     URL param or request body    │
                             └────────────────┬─────────────────┘
                                               │ checkout session / webhook
                                               ▼
                                    ┌───────────────────────┐
                                    │ Stripe (test mode)      │
                                    │ subscription billing    │
                                    └───────────────────────┘
```

Request flow for anything under `/api/*`: `requireAuth` middleware verifies
the JWT and attaches `{ tenantId, userId, role }` to the request. Every route
handler reads `tenantId` from there, never from a URL param or request body,
which is what makes cross-tenant access structurally hard rather than just
policy (see the next section). Zod schemas validate the body before any
query runs. Route handlers that touch more than one table (creating an
invoice with its line items, applying a Stripe webhook) wrap the writes in a
single DB transaction, committed or rolled back as a unit. Background
behavior that looks like it needs a scheduler, overdue invoices, Stripe's
webhook retries, is instead handled as a lazy self-heal on read or an
idempotent upsert, so correctness doesn't depend on anything staying up
between requests.

## Why multi-tenancy is the interesting part

Every tenant-owned table carries a `tenant_id`, and every query in every
route handler is scoped to it from the JWT, never from a URL param or request
body. That one rule is what keeps tenants apart, so it's the one thing tested
hardest: [`server/tests/tenantIsolation.test.ts`](server/tests/tenantIsolation.test.ts)
checks that one tenant can't read, list, update, delete, or even discover the
existence of another tenant's clients or invoices.

## Running it locally

### With Docker

```bash
cp .env.example .env   # fill in DB_PASSWORD, MYSQL_ROOT_PASSWORD, JWT_SECRET
docker compose up --build
```

The API comes up on `:4000`, the web app on `:5173`. `docker-compose.yml`
refuses to start at all if `DB_PASSWORD`, `MYSQL_ROOT_PASSWORD` or
`JWT_SECRET` aren't supplied; see [Deployment](#deployment) for why.

> Built and tested without a Docker daemon in the dev sandbox (API + MySQL
> were run directly, and the frontend talked to them over HTTP). The
> Compose file reflects the same services and env vars, but hasn't been run
> through `docker compose up` end to end. Flag it if something doesn't come
> up clean.

### Without Docker

```bash
# MySQL running locally, database created, then:
cd server && cp .env.example .env && npm install
npm run migrate
npm run dev        # http://localhost:4000

cd ../web && cp .env.example .env && npm install
npm run dev         # http://localhost:5173
```

### Tests, linting, and type checks

```bash
cd server && npm test && npm run lint && npx tsc --noEmit
cd ../web && npm run lint && npm run build   # build includes the type check (tsc -b)
```

Backend tests cover auth, account lockout, tenant isolation, invoices,
billing, migrations (including schema-drift verification and recovery),
Stripe webhook concurrency, invoice counter backfill, the overdue-invoice
job, production secret guards, health checks, and graceful shutdown, plus
regression tests for two real timezone bugs this project's own development
turned up (see [Bugs worth mentioning](#bugs-worth-mentioning)). All of it
runs against a real MySQL database via Supertest, not mocks.

## Deployment

This section is the actual production checklist, not just the local-dev
quick start above.

### Required environment variables

| Variable | Required in production | Notes |
|---|---|---|
| `NODE_ENV` | Yes, set to `production` | This is what turns on every guard below. Without it, the app happily boots with dev defaults, which is correct for local development but not for a real deployment. |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_NAME` | Yes | Standard MySQL connection settings. |
| `DB_PASSWORD` | Yes | No default in production. The app refuses to start without it (`server/src/db/pool.ts`). In development it falls back to `billfold` for convenience. |
| `JWT_SECRET` | Yes | Must be a real, unique secret (e.g. `openssl rand -base64 48`). The app refuses to start if it's missing *or* if it's one of the known placeholder values that are public in this repository: `dev-only-secret-change-me`, `change-me-in-production` (`server/src/utils/auth.ts`). |
| `PORT` | No | Defaults to `4000`. |
| `CLIENT_ORIGIN` | Yes | The exact origin the frontend is served from; used for CORS. |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_PRO` | Only if billing is enabled | Billing routes return a clean 503 (not a crash) when these are unset. |

See `.env.example` (for `docker compose`) and `server/.env.example` /
`web/.env.example` (for running the pieces directly) for the full list with
placeholder values.

### Database migrations

```bash
cd server && npm run migrate
```

Migrations live in `server/src/db/migrations/`, run in filename order, and
are tracked in a `schema_migrations` table so each one runs at most once.
The runner is safe to re-run and safe to interrupt:

- If a migration's DDL fails with a "that already exists" error (e.g. a
  previous run was interrupted partway through), the runner doesn't just
  assume that means it's safe. It checks the actual column/key/foreign-key
  definition in `information_schema` against what the migration asked for.
  If they match, it treats that one statement as already applied and moves
  on; if they differ, or the statement's shape isn't one the checker
  recognizes, it aborts loudly with the mismatch rather than silently
  accepting a schema that doesn't match the code.
- Each migration file should be written so its individual statements are
  safe to retry this way (`IF NOT EXISTS`, etc., where MySQL supports it).

In `docker compose`, migrations run automatically on container start
(`npm run migrate && npm start`, see `docker-compose.yml`).

### Overdue-invoice job

Invoice status also self-heals on every read (a tenant's invoices are
checked for overdue status whenever that tenant's dashboard or invoice list
is loaded), so correctness never depends on a scheduler existing. But a
tenant that doesn't open Billfold for a while would otherwise have overdue
invoices sit as `sent` until their next visit. For that, run the sweep job
on a schedule in production:

```bash
# crontab, run as whatever user/path your deployment uses:
0 1 * * * cd /path/to/server && npm run overdue:check >> /var/log/billfold-overdue.log 2>&1
```

It's safe to run concurrently from more than one instance or to overlap a
slow run. Each tenant's update is an idempotent, individually-scoped
`UPDATE ... WHERE status = 'sent' AND due_date < NOW()`, so a second
simultaneous run just finds nothing left to update.

### Health checks

`GET /health` actually checks database connectivity (`SELECT 1`) rather
than just confirming the process is alive:

- `200 {"ok": true, "database": "up"}`: healthy.
- `503 {"ok": false, "database": "down"}`: database unreachable. Point your
  load balancer / orchestrator's liveness or readiness probe at this so a
  broken DB connection takes the instance out of rotation instead of
  serving errors.

### Shutdown

The server handles `SIGTERM`/`SIGINT` (what `docker stop`, Kubernetes, and
most process managers send) by shutting down gracefully. It immediately
stops accepting new connections, lets in-flight requests finish, then
closes the MySQL pool cleanly before exiting, rather than the OS just
killing the process and abandoning whatever was mid-request. If shutdown
hasn't finished within 10 seconds, or a second signal arrives, it forces an
immediate exit rather than hanging. No extra configuration needed; just
give your orchestrator a reasonable grace period (comfortably over 10s)
before it escalates to `SIGKILL`.

### Logging

Every request logs one structured JSON line on completion (method, path,
status, duration, and tenant/user id when authenticated) to stdout. Pipe
that to whatever log aggregation your deployment already uses.

### What this doesn't cover

This is an app-level checklist, not a complete production architecture.
Still outside its scope: TLS termination, a managed/replicated database
instead of a single container, secrets management beyond environment
variables, horizontal scaling of the API itself, and log aggregation
infrastructure. `docker-compose.yml` is a local-dev/demo convenience, not a
production deployment manifest; see the comment at the top of that file.

## Security

- Passwords hashed with bcrypt (cost 11), never logged or returned.
- Login and signup are rate-limited (20 attempts per 15 minutes per IP), on
  top of a per-account lockout: 5 wrong passwords locks that account for 15
  minutes, independent of which IP the attempts came from.
- A wrong password and a nonexistent email return the exact same response,
  so a failed login can't be used to find out which emails have accounts.
- Every tenant-owned row is scoped to the caller's `tenant_id` from the JWT,
  never from a URL param or request body; see
  [`tenantIsolation.test.ts`](server/tests/tenantIsolation.test.ts).
- Security headers via Helmet (HSTS, no-sniff, locked-down CSP, no framing).
- Stripe webhook signatures are verified against the raw request body.
- In production, the app refuses to start with a missing `DB_PASSWORD`, a
  missing `JWT_SECRET`, or a `JWT_SECRET` set to one of this repo's own
  known placeholder values; see [Deployment](#deployment).

## Bugs worth mentioning

Two separate bugs in this project came from the same root cause: a
date/time value round-tripping through JavaScript's `Date` without its
timezone made explicit, which is exactly the kind of bug that stays
invisible as long as development happens to run in UTC and shows up the
moment it doesn't.

**Invoice dates landing one day early in the generated PDF**, whenever the
server ran east of UTC. `mysql2` returns `DATE` columns as JS `Date` objects
built in the server's local timezone; formatting that `Date` while forcing
UTC output shifted the displayed day backward. Fixed by returning dates as
plain `'YYYY-MM-DD'` strings from the database (`dateStrings: true`) and
parsing them explicitly rather than ever constructing a `Date` from them.
Locked in by [`server/tests/dates.test.ts`](server/tests/dates.test.ts),
which renders a real PDF and reads it back with `pdftotext` to check the
exact date text.

**Account lockout silently not engaging**, on any host whose local timezone
isn't UTC, found during this audit. Login compared `locked_until` (fetched
as a naive `"YYYY-MM-DD HH:MM:SS"` string, same `dateStrings: true` setting
as above) against `Date.now()` by doing `new Date(locked_until)`, but a
string in that shape, with no `T` or `Z`, is parsed as *local* time, not
UTC. On a server running several hours ahead of UTC, that made an active
lock look already expired, letting a locked-out account log in anyway after
exactly 5 wrong passwords instead of being blocked for 15 minutes. Fixed by
moving the comparison into the query itself (`locked_until > NOW()`,
computed by MySQL) instead of round-tripping the value through JS at all,
the same fix shape as the overdue-invoice check, which was already written
that way. See [`server/src/routes/auth.ts`](server/src/routes/auth.ts) and
[`server/tests/accountLockout.test.ts`](server/tests/accountLockout.test.ts).

## Known limitations

- **Stripe runs in test mode.** The checkout and webhook code paths are real
  (see [`server/src/routes/billing.ts`](server/src/routes/billing.ts)),
  nothing about them is mocked, but no real card has ever been charged
  through this app.
- **No password reset flow.** Signing up, logging in, and account lockout are
  all implemented; recovering a forgotten password isn't, since it needs an
  email-sending service this project intentionally doesn't run.
- **Per-invoice currency, not currency conversion.** Each invoice carries its
  own currency, and the dashboard totals each one separately rather than
  adding them together. There's no exchange-rate lookup or FX rollup, by
  design rather than by gap.
- **Single-instance deployment shape.** No horizontal scaling, managed
  database, or CDN/TLS termination built in; see
  [What this doesn't cover](#what-this-doesnt-cover) above. Fine for a
  showcase, not how you'd run this for real customers.
- **No file attachments or recurring invoices.** Out of scope for what this
  project set out to demonstrate.

Dependency audit: `zod` and `react-router-dom` both carried disclosed
advisories as of the last audit and have since been upgraded to patched
versions (`zod` 4.6.7+, `react-router-dom` 7.18.3+), re-verified with
`npm audit` and the full test suite. The only advisories left in either
package are in dev-only tooling (`vite`/`vitest`'s `esbuild` chain) that
never ships to production; see `npm audit` in `server/` or `web/` for
specifics.

## License

MIT
