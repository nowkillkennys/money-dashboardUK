# Open Banking bank sync — Enable Banking (AIS, read-only)

Scaffolding for pulling real transactions/balances from Monzo, Barclays, Revolut, Aqua (NewDay) and Capital One, via Enable Banking's free "Restricted Production" AIS access. No payment-initiation code exists anywhere in this slice — the client only implements the read-only AIS endpoints (`/aspsps`, `/auth`, `/sessions`, `/accounts/.../details`, `/accounts/.../balances`, `/accounts/.../transactions`); `/payments` is deliberately not implemented. Nothing in this slice has run against a real Enable Banking application yet — no application has been registered — so everything below is built and unit-tested against documented API shapes and mocked responses, not a live sandbox.

## What's built

- `lib/workspace/secrets.ts` — AES-256-GCM encryption-at-rest for anything that has to be stored and played back later (a bank session id here; catalog-account passwords in a later phase). Key comes from `WORKSPACE_SECRETS_KEY`.
- `lib/workspace/enable-banking.ts` — the API client (JWT request signing + the AIS calls above), written directly from Enable Banking's published API reference. Unit-tested in `__tests__/enable-banking.test.ts` against a throwaway RSA key pair and mocked `fetch` — verifies the JWT is well-formed and correctly signed, and that each call's request/response shape matches what Enable Banking documents.
- `lib/workspace/main-bank-sync.ts` — the command module, plugged into the existing `executeMainCommand` dispatcher: `bank_connection.create`, `.activate`, `.map_account`, `.reauthorize`, `.disconnect`, and `sync.apply` (the idempotent bulk writer — re-running a sync never duplicates a transaction, same pattern as PDF-import dedup). Covered by `tests/workspace/main-bank-sync.test.ts` (4 tests against the real Postgres schema/RLS, not mocked): create→activate→map→sync→replay-doesn't-duplicate, disconnect preserves history, stale-version rejection, and that encrypted session bytes never contain the plaintext or reach a command response.
- Migration `012-bank-sync.sql` — new tables plus independent `bank_sync`/`catalog_sync` on/off switches on `workspace_features`, separate from "manual input". Applied and tested against the isolated `db-test` database; not yet applied to the main database (do that once you're ready to actually use this).
- `app/api/workspace/features/route.ts` — extended (not replaced) to also read/set `bank_sync`/`catalog_sync`, the same way `manual`/`pdf` already work. Existing callers sending only `{manual, pdf}` are unaffected.
- Three routes:
  - `POST /api/workspace/bank-sync/connect` — session-authenticated. Starts a consent redirect for a chosen bank.
  - `GET /api/workspace/bank-sync/callback` — where Enable Banking redirects the user back to after consent. Exchanges the code, discovers accounts, activates the connection.
  - `POST /api/workspace/bank-sync/run` — bearer-protected (`WORKSPACE_CRON_SECRET`), no session. Meant to be called by a host-level scheduler, not the browser. Takes `{owner_id}` in the body (see "Why owner_id is explicit" below).
- A new `sync` service in `compose.workspace.yml` — the only container with outbound internet access. The browser-facing `workspace` container stays on the internal-only network exactly as before; nothing about its isolation changed.
- `scripts/workspace-env.cjs` now also generates `WORKSPACE_SECRETS_KEY` and `WORKSPACE_CRON_SECRET` (additive — re-running it only adds keys that are missing, never rotates existing ones).

## Why owner_id is explicit on the run route

The app's database role (`workspace_app`) has no grant to read `workspace_users` at all — only `auth_service` can (see `migrations/workspace/001-auth.sql`). That's deliberate, existing isolation, and this work doesn't touch it. Since there's no way for the run route to discover "which users have an active connection" on its own, and this is a single-operator app, the scheduler just passes the one account's `owner_id` it already knows. If this app ever becomes genuinely multi-user, that's a real design decision to revisit — not something to paper over here.

## What's verified

- Typecheck, lint, full 117-test unit suite (108 existing + 9 new Enable Banking client tests against a mocked `fetch` and a throwaway RSA key pair), and the 105-test Postgres suite (101 existing + 4 new bank-sync command tests) against the migrated `db-test` database — all pass.
- `docker compose -f compose.workspace.yml config` validates cleanly with the new `sync` service.
- Nothing about the live `:13022` preview or its network isolation was touched.
- Two real bugs were caught and fixed by this testing, before any live credentials exist: (1) a missing-application-id error was being masked as a generic "could not reach Enable Banking" network error; (2) the database role was missing `UPDATE` on `money_bank_sync_transactions`, which would have made the very first real sync fail outright.

## What's NOT verified, and can't be without you

1. **Whether Enable Banking actually covers Aqua and Capital One.** Confirmed real-world: Monzo, Barclays, Revolut. Unconfirmed: Aqua, Capital One. First call to make once you have credentials: `GET /aspsps?country=GB` and search the response.
2. **Whether the JWT signing / request shapes are exactly right.** This was built from Enable Banking's documented API reference, not from a live round-trip — their actual behaviour could differ in some corner the docs don't cover. The first real `/aspsps` call is the test of this.
3. **The actual consent/redirect UI.** No settings-page UI exists yet for starting a connection, seeing its status, mapping a discovered account to one of yours, or a "reconnect" banner when consent lapses. Deliberately not built yet — there's no way to visually verify a flow that redirects to a real bank's consent page without a real application registered, and building it blind risked wasted effort. Worth doing once you can actually click through it.
4. **The scheduler itself.** Nothing calls `/api/workspace/bank-sync/run` on a timer yet — that needs a cron job or systemd timer on the host hitting `http://127.0.0.1:13024/api/workspace/bank-sync/run` (the new `sync` container's loopback port) with `Authorization: Bearer <WORKSPACE_CRON_SECRET>` and `{"owner_id": "<your user id>"}`. `WORKSPACE_CRON_SECRET` is in `.uk-work/workspace.env`.

## Remaining steps that need you specifically

1. Register a free "Restricted Production" application at enablebanking.com (name, redirect URL — use `http://127.0.0.1:13022/api/workspace/bank-sync/callback` for local use, an email, placeholder privacy/terms URLs if you don't have real ones yet). No card, no contract, no FCA registration for this tier.
2. You'll get an application ID and a private key (`.pem`). Add to `.uk-work/workspace.env`:
   ```
   ENABLE_BANKING_APPLICATION_ID=<the application id>
   ENABLE_BANKING_PRIVATE_KEY=<base64 of the whole .pem file>
   ```
   (base64 it so the multi-line PEM survives a single-line `KEY=VALUE` file — e.g. `base64 -i application_private_key.pem | tr -d '\n'`). Never commit this file; it's already excluded the same way the rest of `.uk-work` is.
3. Run `GET /aspsps?country=GB` (once the above is in place, I can do this for you) and confirm Aqua/Capital One coverage.
4. Apply migration `012-bank-sync.sql` to the main database (same careful process as 010/011 — backup first).
5. Bring up the new `sync` service: `docker compose -f compose.workspace.yml up -d sync`.
6. Set up the host-level scheduler call described above.
7. Decide on the settings-page UI and build it — this is the one piece that genuinely needs a working connection to design against sensibly.
