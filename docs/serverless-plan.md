# Serverless deployment on Netlify

Status: **proposal**, being built as a stack of PRs on top of #129 (`coordination-interfaces`).
Decisions marked **(open)** are waiting on the owner.

## Goal

Run the sync server without a long-lived process:

| Piece                    | Runs as                                                          | Talks to                                   |
| ------------------------ | ---------------------------------------------------------------- | ------------------------------------------ |
| Sync (`/sync`, `/books`) | Netlify **Edge Function** (Deno)                                 | Netlify Blobs (documents), hosted Postgres |
| Auth, users, recipes     | Netlify **Function** (Node)                                      | Blobs, Postgres                            |
| Admin console            | Netlify **Function** (Node)                                      | Hosted Postgres (`pg`)                     |
| AI gateway               | Netlify **Function** (Node) + scheduled and background functions | Postgres, the separate AI servers          |

The web app is already served from the same Netlify site, so every piece shares one origin and one
cookie jar.

## Facts that shape the design

Checked against Netlify's docs; recheck before relying on them.

- **Edge Functions** have a 50 ms CPU limit per request (waiting on I/O is free; `waitUntil` work
  counts), 20 MB code after compression, 40 s to the response headers, and run on Deno with npm
  support in beta ([limits](https://docs.netlify.com/build/edge-functions/limits/)).
- **Functions** are synchronous for up to 60 s; **scheduled** functions get 30 s; **background**
  functions run up to 15 minutes and answer 202 at once
  ([configuration](https://docs.netlify.com/build/functions/configuration/),
  [scheduled](https://docs.netlify.com/build/functions/scheduled-functions/),
  [background](https://docs.netlify.com/build/functions/background-functions/)).
- **Blobs** offer `onlyIfNew` and `onlyIfMatch` (ETag) writes
  ([docs](https://docs.netlify.com/build/data-and-storage/netlify-blobs/)), but Netlify's own guidance
  says blobs have no concurrency control and read-modify-write belongs in a database
  ([skill](https://github.com/netlify/context-and-tools/blob/main/skills/netlify-blobs/SKILL.md)), and a
  conditional write that fails with a non-412 status can report `modified: true`
  ([netlify/primitives#741](https://github.com/netlify/primitives/issues/741)). So **blobs hold document
  bytes only; locks, single-use values and limits go in Postgres.**
- Nothing survives between invocations: no in-memory queue, no `AiJobRegistry`, no hourly
  `setInterval` (key reload, job sweep).

## Risks to measure before committing to the edge

1. **Does `/sync` fit in 50 ms of CPU?** It decodes the book, merges the client's update with Yjs,
   encodes the whole state and checks the update (`checkBookUpdate`, a `Y.snapshot` comparison for
   viewers). A large book may not fit. PR 4 is a measurement spike and the fallback is the same
   handler as a Node function (PR 5 is written so either hosts it). Nothing downstream changes.
2. **ML-DSA-65 in JavaScript.** Verifying a ~4.6 KB token is the edge's per-request cost; signing
   (login, refresh) is dearer. The plan keeps **signing in the Node function and only verification on
   the edge**, which also keeps the signing seeds off the edge entirely (the edge reads public keys
   only). If verification alone is too slow, the whole API moves to Node.
3. **Postgres from Deno.** The edge cannot use `pg` over TCP; it needs an HTTP or WebSocket driver
   (Neon's serverless driver if the database is Netlify DB / Neon). Lock leases must work over
   statements that are not one interactive transaction.

## The stack

Each PR is its own branch based on the one before, with tests, and leaves `npm run server` and the
e2e suite working.

0. **#129 Coordination interfaces** (open). `KeyedLock`, `EphemeralStore`, `AttemptLimiter`, memory
   implementations, injected.
1. **This plan** (`docs/serverless-plan.md`).
2. **Web-standard HTTP layer.** Move the Express routers and middleware to Hono (`Request` →
   `Response`), which runs on Node, Deno and Netlify. Node serves it with `@hono/node-server`, so
   `npm run server`, `startup.test.ts` and e2e stay. Tests use `app.request()` instead of supertest.
   Split by router so each review is small: (a) middleware, CORS, cookies, well-known; (b) auth and
   oauth; (c) users, sync, books; (d) server-user, license routes, recipes, ai. **(open: Hono)**
3. **Postgres-backed `Coordination`.** Lease-row `KeyedLock` (a held transaction would deadlock
   nested keys on PGlite and does not work over an HTTP driver), a TTL table for `EphemeralStore`
   (`take` is one `DELETE … RETURNING`, so atomic), a table-backed `AttemptLimiter`. Runs the PR 0
   contract suites against PGlite and `pg`. New migration. `startServer` picks it when
   `DATABASE_URL` is Postgres.
4. **Edge spike.** `netlify/edge-functions/sync.ts` running the PR 2 handler, plus a benchmark of
   `/sync` on a realistic book and of token verification, recorded in this doc. Decides edge vs Node
   for sync.
5. **Split key storage and token verification.** The edge reads public keys (JWKS) from a store that
   holds no seeds; the Node function reads the seeds. `verifyJwt` runs on Deno (check `@noble/post-quantum`
   there). Replace the hourly key reload with a read on use, cached per instance.
6. **Sync on the edge** (or the fallback Node function, per PR 4): `/sync`, `/books`, and the parts of
   `/users` the hot path needs, over Blobs and the Postgres coordination. `bookUserSeen` stays
   best-effort.
7. **API Node function.** `/auth`, `/oauth`, `/users`, `/server-user`, `/recipes`,
   `/.well-known`. `netlify.toml` routes by path; `_redirects` keeps `/just-the-recipe`. Scheduled
   function replaces the hourly sweeps.
8. **Admin console as a Node function** on hosted Postgres: `pg` with a pooled connection string and
   one connection per invocation, migrations run by `npm run db:migrate` at deploy (not at cold
   start), bootstrap admin created by the existing `admin:setup` CLI against the hosted database. Sessions,
   TOTP and the secret box already live in Postgres and the key store, so the console is stateless.
9. **AI gateway data model.** Migration: `ai_servers` (address, secret, models, max concurrency,
   `status`, `loaded_models`, `queue_depth`, `last_checked_at`) and `ai_requests` (the queue: job and
   step, kind, payload, required model and capabilities, `queued | running | done | failed`, assigned
   server, answer). Admin pages to add, edit and disable servers. `AiJobControl` becomes database
   state (stop and pause are already stored; "stop in flight" becomes the dispatcher noticing it).
10. **Status fan-out.** A scheduled function checks every enabled server in parallel
    (`Promise.allSettled`, per-server timeout well under its 30 s), calling `/ai/status` and Ollama's
    `/api/ps`, and stores the result. Shown on the console's `/jobs` page.
11. **Queue and dispatch.** `POST /ai/*` stops calling the model and instead enqueues, answering 202
    with a request id; a background function (15 min) dispatches: pick an enabled, healthy server that
    has the model and a free slot, least loaded first, otherwise leave queued (retry on enqueue, on
    completion and on the scheduled tick); run the step through `tracedRunner` (so licenses, token
    limits, pause and stop still apply); store the answer. Failures keep today's `AiFailureReason`s.
12. **Web app: async AI.** `UserServerApi` AI methods become submit + poll
    (`GET /ai/requests/:id`), still returning `ServerResult` so `ImportAiProgress` is unchanged apart
    from showing "Waiting for a server (n ahead)". Fake server in tests follows.
13. **Deployment and runbook.** `netlify.toml`, env vars per function, `netlify dev` for local, CI
    deploy previews, a cutover checklist (storage already Blobs; set `DATABASE_URL`), update
    `AGENTS.md` and `PROJECT_SUMMARY.md`.

## Open questions

1. **Postgres host and driver.** Netlify DB (Neon) is the natural fit (HTTP driver for the edge, `pg`
   for Node). Anything else needs an HTTP-capable driver for PR 3 and 6.
2. **How do AI servers become reachable?** A push gateway (as asked: Netlify calls them) needs each
   Ollama host on a public address, a Tailscale Funnel, or similar; Netlify cannot join a tailnet. The
   alternative is a pull model (a small worker next to each Ollama polls the gateway for work and
   posts answers), which needs no inbound port but replaces the fan-out with heartbeats. This plan
   assumes push.
3. **Edge, or Node for sync?** Decided by PR 4's numbers.
