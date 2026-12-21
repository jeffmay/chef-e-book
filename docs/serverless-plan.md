# Serverless deployment on Netlify

Status: **proposal**, being built as a stack of PRs on top of #129 (`coordination-interfaces`).
The owner has decided: coordination on Blobs with ETag retries, a pull-based AI queue with work
stealing, and Hono.

## Goal

Run the sync server without a long-lived process:

| Piece                    | Runs as                                            | Talks to                                |
| ------------------------ | -------------------------------------------------- | --------------------------------------- |
| Sync (`/sync`, `/books`) | Netlify **Edge Function** (Deno)                   | Netlify Blobs (documents, coordination) |
| Auth, users, recipes     | Netlify **Function** (Node)                        | Blobs, Postgres                         |
| Admin console            | Netlify **Function** (Node)                        | Hosted Postgres (`pg`)                  |
| AI gateway               | Netlify **Function** (Node) + a scheduled function | Postgres; the AI workers poll it        |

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
  ([netlify/primitives#741](https://github.com/netlify/primitives/issues/741)); `setJSON` has also been
  reported to drop its conditions. **The owner chose to coordinate through Blobs anyway**, so PR 3
  wraps them (see below) and tests the failure modes, and the sync path needs no database driver on
  the edge.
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
3. **Blobs as the coordination store.** Against Netlify's advice, so the adapter must not trust a
   write's `modified` flag: it uses `set` (never `setJSON`), refuses an empty ETag (which makes the
   write unconditional), and reads the key back after a claimed win. The adapter has a fault-injection
   test double (a write that fails with 503 and says it modified). Two things limit the damage of a
   lost lock: clients send the whole book on every sync, so a lost book write heals on the next one,
   and the three places that truly need atomicity (refresh-token rotation, username reservation,
   access lists) use ETag compare-and-swap directly instead of a lease.

## The stack

Each PR is its own branch based on the one before, with tests, and leaves `npm run server` and the
e2e suite working.

0. **#129 Coordination interfaces** (open). `KeyedLock`, `EphemeralStore`, `AttemptLimiter`, memory
   implementations, injected.
1. **This plan** (`docs/serverless-plan.md`).
2. **Web-standard HTTP layer.** Move the Express routers and middleware to Hono (`Request` →
   `Response`), which runs on Node, Deno and Netlify. Node serves it with `@hono/node-server`, so
   `npm run server`, `startup.test.ts` and e2e stay. Tests use `app.request()` instead of supertest.
   Split so each review is small, each PR leaving a working server: (a) the Hono app, CORS,
   well-known and a bridge that hands every other path to the Express routers (**done**, see "Moving
   to Hono" in `AGENTS.md`); (b) auth and oauth, with the cookies and the Hono `authenticate` they need (**done**);
   (c) users, sync, books (**done**); (d) server-user, license routes, recipes, ai, then delete the bridge and
   Express (**done**; the admin console still uses Express until PR 8).
3. **Blob-backed `Coordination`.** A `VersionedStore` over Blobs (`load` returns the ETag,
   `saveIfVersion`, `saveIfAbsent`, with the guards above), then: a lease `KeyedLock` (`lock-<key>`
   created with `onlyIfNew`, holding an expiry, an expired lease taken over with `onlyIfMatch`,
   released only if its ETag still matches); an `EphemeralStore` whose value carries its expiry and
   whose `take` wins by overwriting the entry with a tombstone `onlyIfMatch` (exactly one racing taker
   succeeds); a limiter that appends failures by compare-and-swap, best effort under contention.
   Runs the PR 0 contract suites, with a fake Blobs server that races writers. `startServer`
   and the functions pick it when `STORAGE_ENGINE=netlify-blobs`. **Done** for the store, lock,
   ephemeral store and limiter (`coordination/blobs/`).
   **3b. Compare-and-swap state. Done.** `DocumentStore` gained `loadVersioned` / `saveIfVersion`
   (a counter in memory, a content hash for files, the ETag on Blobs with the same read-back guards
   as `VersionedStore`). Refresh rotation spends a token by overwriting it `saveIfVersion` (one
   racer wins), usernames are claimed with `saveIfAbsent` (no global lock), and access lists are
   created with `saveIfAbsent` and changed in `BookAccessRepository.modify` loops, as are the
   per-user book indexes. The `refresh-tokens` and `book-access-index` locks are gone. User and
   book _documents_ still run under the `users` and `books` locks (merging Yjs updates is not a
   compare-and-swap yet); the access mirror is written inside the `books` lock from the list as it
   is by then.
4. **Edge spike.** `netlify/edge-functions/sync.ts` running the PR 2 handler, plus a benchmark of
   `/sync` on a realistic book and of token verification, recorded in this doc. Decides edge vs Node
   for sync.
5. **Split key storage and token verification.** The edge reads public keys (JWKS) from a store that
   holds no seeds; the Node function reads the seeds. `verifyJwt` runs on Deno (check `@noble/post-quantum`
   there). Replace the hourly key reload with a read on use, cached per instance.
6. **Sync on the edge** (or the fallback Node function, per PR 4): `/sync`, `/books`, and the parts of
   `/users` the hot path needs, over Blobs and the blob-backed coordination. `bookUserSeen` is not called from the sync path.
7. **API Node function.** `/auth`, `/oauth`, `/users`, `/server-user`, `/recipes`,
   `/.well-known`. `netlify.toml` routes by path; `_redirects` keeps `/just-the-recipe`. Scheduled
   function replaces the hourly sweeps.
8. **Admin console as a Node function** on hosted Postgres: `pg` with a pooled connection string and
   one connection per invocation, migrations run by `npm run db:migrate` at deploy (not at cold
   start), bootstrap admin created by the existing `admin:setup` CLI against the hosted database. Sessions,
   TOTP and the secret box already live in Postgres and the key store, so the console is stateless.
9. **AI queue data model.** Migration: `ai_workers` (name, a hashed secret made in the console,
   models, max concurrency, `status` `up | down`, `loaded_models`, `last_heartbeat_at`) and
   `ai_requests` (the queue: job and kind, payload, required model, optional `preferred_worker`,
   `queued | running | done | failed`, `claimed_by`, `lease_expires_at`, attempts, answer, steps).
   Console pages to add, disable and rotate the secret of a worker. `AiJobControl` becomes database
   state: stop and pause are already stored, and a worker sees them on its next heartbeat.
10. **AI worker.** A small Node program (`packages/ai-worker`) that runs next to each Ollama. It reuses
    `createOllamaRunner` and the prompts (`organize`, `interpretRecipe`), which move out of the sync
    server so a multi-prompt request is orchestrated where the model is. It polls
    `POST /ai/worker/claim` (a long poll, up to about 25 s, then 204), heartbeats every few seconds
    with its status, loaded models and queue depth, renews the lease of what it runs, and posts the
    answer with the steps it took (system prompt, prompt, tokens, timings) for `ai_job_steps`.
11. **Queue, leases and work stealing.** `POST /ai/*` enqueues and answers 202 with a request id.
    A claim is one `UPDATE … WHERE id = (SELECT … FOR UPDATE SKIP LOCKED)`, so exactly one worker gets a
    request. A worker may claim a request when it has the model and either nothing is preferred, it
    is the preferred worker, or **it is stealing**: the preferred (or claiming) worker's heartbeat has
    lapsed or its lease expired. A scheduled function marks workers with a stale heartbeat `down`
    (so their leases expire and their queued work becomes stealable) and sweeps the old jobs, replacing
    the hourly timers. Steps are pure (prompt in, answer out), so rerunning a stolen one is safe; the
    first answer to arrive wins and a late one from the original worker is dropped. Licenses and token
    limits (`admitAiJob`, `stepRefusal`) are checked when a request is enqueued and again at claim;
    pause and stop at claim and at each heartbeat; the token count is settled when the answer is
    posted (it is a soft limit already). Failures keep today's `AiFailureReason`s.
12. **Web app: async AI.** `UserServerApi` AI methods become submit + poll
    (`GET /ai/requests/:id`), still returning `ServerResult` so `ImportAiProgress` is unchanged apart
    from showing "Waiting for a server (n ahead)". Fake server in tests follows.
13. **Deployment and runbook.** `netlify.toml`, env vars per function, `netlify dev` for local, CI
    deploy previews, a cutover checklist (storage already Blobs; set `DATABASE_URL`), update
    `AGENTS.md` and `PROJECT_SUMMARY.md`.

## Open questions

1. **Edge, or Node for sync?** Decided by PR 4's numbers.
2. **Worker preference.** Should a user or book be able to prefer a worker (a request then waits for
   it and is stolen only when it is down), or is any worker with the model fine for now? The queue
   supports both; the web app does not ask yet.
