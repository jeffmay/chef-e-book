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

## Spike results (PR 4)

Measured with `npm run bench:edge` (`packages/server/src/bench/edgeBench.ts`) on Node 24.6, an Apple
M-series laptop, in-memory stores, one thread. **This is Node (V8, like Deno), not Deno, and not
Netlify's hardware:** treat the numbers as ratios, and expect the edge's CPU to be slower. Waiting
on Blobs costs no CPU on the edge, so only the work between awaits is counted here.

**Tokens (ML-DSA-65, ~4.7 KB token).** Risk 2 did not materialise.

| Operation                                | p50     | p95     |
| ---------------------------------------- | ------- | ------- |
| `verifyJwt`, warm                        | 0.14 ms | 0.37 ms |
| first `verifyJwt` (cold JIT)             | 1.1 ms  |         |
| `issueAccessToken` (sign), warm          | 0.38 ms | 0.88 ms |
| ring key from a seed (`ml_dsa65.keygen`) | 0.13 ms | 0.18 ms |

Verification is a rounding error against 50 ms even at 10x. Signing on the edge would also fit, so
splitting it off (PR 5) is about keeping seeds off the edge, not about CPU. Deriving each ring key
from its seed costs 0.13 ms a key, so a public-keys-only ring saves little CPU either.

**`POST /sync`, the client sending its whole copy plus one edit, as the web app does.** The books
are synthetic but shaped like the app's (one JSON string per recipe, each version ~3 KB):

| Book                               | Y state | Request/response (base64) | `/sync` p50 | p95     |
| ---------------------------------- | ------- | ------------------------- | ----------- | ------- |
| small: 20 recipes, 150 ingredients | 94 KB   | 125 KB                    | 1.4 ms      | 2.0 ms  |
| medium: 100 recipes x 2 versions   | 688 KB  | 0.9 MB                    | 6.8 ms      | 7.5 ms  |
| large: 400 recipes x 2 versions    | 2.6 MB  | 3.5 MB                    | 24.5 ms     | 26.6 ms |
| huge: 900 recipes x 2 versions     | 5.9 MB  | 7.9 MB                    | 55 ms       | 58 ms   |

A viewer's sync of the medium book (the `Y.snapshot` comparison) is 7.1 ms, no dearer. The default
kitchenware is 19 rows, so a book is small until someone imports a dataset. The cost grows linearly
with state size, and about half of it is `Y.encodeStateAsUpdate` (writing every string as UTF-8);
applying the update is under 3%, and JSON, base64 and body reading together under 10%.

- **Where the limit bites:** the 50 ms CPU limit is reached near 5 MB of state on this laptop, so
  perhaps **2 to 3 MB on the edge's CPUs**, which is a few hundred recipes with two versions each.
  The 10 MB body limit (`MAX_BODY_BYTES`) is hit at about 7 MB of state, after base64, so the two
  limits are of the same order.
- **Cold start:** importing the sync-only app takes ~145 ms under Node (type stripping included),
  against ~260 ms for the whole server. The edge bundle is **600 KB (200 KB gzipped)** against the
  20 MB limit; arktype is 365 KB of it. It is not known whether module initialisation counts toward
  the first request's 50 ms.
- **Base64:** `Buffer` encodes the 5.9 MB state in 0.3 ms; the shared `toBase64` (`btoa` over
  chunks) takes 70 ms. The sync route now imports `Buffer` from `node:buffer` explicitly, so it does
  not depend on a global that Deno may not provide. The slow `toBase64` is also what the web app
  uses to send a book; on the tablet that is worth a look (an unrelated follow-up).

**Verdict.**

1. **Host sync on the edge (PR 6), with the Node function as the fallback.** For books under a few
   MB it uses a few percent of the limit, and the handler is the same `createSyncApp`, so falling
   back is a deployment change, not a rewrite.
2. **Large books are the risk, not tokens.** If real books outgrow the limit, the fix is a protocol
   change, not a platform change: the client sends its state vector and an update, and the server
   answers with only what the client lacks (`Y.encodeStateAsUpdate(doc, stateVector)`), and skips
   writing when nothing changed. That cuts the CPU and the bandwidth, but it is a wire change and
   old clients need the whole-state path. Not done here.
3. **Still unverified, and to check first in PR 6:** that the handler and its npm imports run on
   Deno (`Deno` is not installed here), that `@netlify/blobs` and the blob-backed coordination
   behave in the edge runtime, and the real CPU time on a deploy preview (log it per request).

**What the spike found while building the sync-only app:**

- Everything reached from `/sync` imported `@recipe-book/admin`'s barrel, and so Postgres, Express
  and argon2, through `MemoryAttemptLimiter`. The admin package now exports
  `@recipe-book/admin/attemptLimiter` and the coordination files import that instead.
- `src/edge/__tests__/createSyncApp.test.ts` walks the imports reachable from the edge entry points
  and fails on any package not on an allowlist (`import type` does not count), so the edge graph
  cannot grow a Node-only dependency without a deliberate change.
- `createSyncRoutes` takes a `SyncAuth` (ring, issuer, origins, clock and `users.loadState`) instead
  of the whole `AuthServices`.
- The spike's handler was kept out of any `netlify/edge-functions/` folder, which Netlify deploys by
  itself; PR 6 put its wrappers in `src/netlify/edge-functions/`, which only a `netlify.toml` entry
  activates. Its key ring held seeds in the spike; PR 5 replaced it with public keys only.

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
   Express (**done**, the console too: PR 8).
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
4. **Edge spike. Done**, see "Spike results" below. `edge/createSyncApp.ts` is the sync-only app,
   `npm run bench:edge` the measurements.
   Verdict: sync fits the edge for ordinary books, ML-DSA is not a problem, host it on the edge with
   the Node function as the fallback.
5. **Split key storage and token verification. Done.** `auth/verifyKeys.ts` holds everything that
   only _checks_ tokens (`VerifyKeyRing`, `TOKEN_ALGORITHM`, the published-keys schema and
   `createVerifyKeyReader`); `signingKeys.ts` (seeds, rotation, `SigningKeyRing extends
VerifyKeyRing`) is never imported by the edge, which a test checks. `loadAndPublishSigningKeys`
   writes the public keys to their own store (`public_keys`, Netlify `chefe-public_keys`) before any
   token is signed with a new key. The edge reads that store on use, cached 60 s per instance, and
   reloads once (at most every 5 s) for a token naming an unknown `kid`, so a rotation needs no
   timer. `verifyJwt` on Deno is still unverified: see PR 6.
6. **Sync on the edge** (or the fallback Node function, per PR 4). **Built, not activated.**
   `/sync` and `/books` over Blobs and the blob-backed coordination (`edge/buildSyncApp.ts`),
   wrapped as an edge function (`src/netlify/edge-functions/sync.ts`) and, as the one-line fallback,
   as a Node function (`src/netlify/fallback-functions/sync.ts`, in its own folder so the API function never deploys with it); `netlify.toml` lists whichever is active
   (PR 13). Decisions:
   - **`/users` stays on the Node function (PR 7), not the edge.** The plan said "the parts of
     `/users` the hot path needs", but nothing in `/users` is hot enough to justify it:
     `POST /users/sync` verifies ML-DSA-87 account signatures, writes under the user lock and the
     username claims, and tells the admin database about the book user (`bookUserSeen`), which the
     edge has no connection for. `/sync`, the book list and the access requests are what the web
     app does continuously.
   - **`GET /books/:id/access` is passed on.** Its members carry `licensed` (Server AI), read from
     the admin database. The edge app answers any path it does not fully serve with an empty 404
     marked `x-chefe-passthrough`, and the wrapper hands those to `context.next()` (the Node
     function); `excludedPath` in the config says the same declaratively. The Node fallback cannot
     pass on, so it relies on `excludedPath` and answers a plain 404.
   - **The edge never calls `bookUserSeen`** and reads accounts and usernames only; the admin
     database learns of book users at login and account sync on the Node side.
   - `Server-Timing: app;dur=<ms>` is added with `SERVER_TIMING=1` (wall time, not CPU), to read the
     real cost on a deploy preview.
   - Netlify Blobs authenticate from the runtime's own context on the edge and in functions, so
     `buildSyncApp` passes a site id and no token; outside Netlify `getStore` refuses, which the
     tests replace with `FakeBlobs`.

   **To activate** (PR 13 does it with the rest of `netlify.toml`): set `NETLIFY_PROJECT_ID`,
   `PUBLIC_URL`, `CORS_ORIGINS` (and `SERVER_TIMING=1` on a preview) on the site, then point
   `netlify.toml` at the folder:

   ```toml
   [build]
     edge_functions = "packages/server/src/netlify/edge-functions"
     # or, for the fallback, instead of the line above:
     # functions = "packages/server/src/netlify/functions"
   ```

   **Still to verify, on a deploy preview** (nothing here ran on Deno or on Netlify): that the
   handler and its npm imports run on Deno; that `@netlify/blobs` and the blob-backed locks behave in
   the edge runtime; the real CPU time per request (`Server-Timing`, the Netlify function logs)
   against the 50 ms limit; and Netlify's request body limit for the edge against our 10 MB.
   Anything that fails moves the wrapper to the Node function and nothing else changes.

7. **API Node function.** **Built, not activated.** `/auth`, `/oauth`, `/users`, `/server-user`,
   `/recipes`, `/ai`, `/.well-known` and `GET /books/:id/access`, as `src/netlify/functions/api.ts`
   over `openApiApp` (`src/api/`), plus a scheduled `sweep.ts`. Decisions:
   - **Paths are declared in each function's own `config`, not in `netlify.toml`**, so the routing
     is reviewed beside the code. `src/netlify/__tests__/functions.test.ts` checks that every route
     is claimed by exactly one of {edge, API} and exactly one of {fallback, API}. `_redirects`
     keeps `/just-the-recipe` as it is.
   - **`/sync` and the rest of `/books` are not in the API function's paths**, so no path is claimed
     twice. The function still mounts them (it is the whole server), so it is also what the
     edge/fallback functions' code is checked against in `nodeAndEdge.test.ts`.
   - **No timers.** What the long-running server does on `setInterval` happens in two places:
     at the start of a request when due (`SigningKeyHolder.refreshIfStale`: hourly, a failed load
     keeps the keys in use and is retried after 5 s) and in the scheduled function (`runSweep`,
     `@hourly`), which rotates and publishes the token keys even if no API instance has started
     (the edge only reads the published public keys), finishes idle AI jobs and clears old prompts
     and answers. Both are safe on any number of instances.
   - **No migration at cold start.** `npm run db:migrate` (`src/scripts/dbMigrate.ts`) runs at
     deploy, before the new functions go live; the function bundle has no SQL files to read, and
     many cold starts racing a migration is what the advisory lock protects against, not a reason
     to run it there. A function that finds a table missing means it has not run. (PR 8 wires it
     into the deploy.)
   - **Settings:** the server's own variables with `STORAGE_ENGINE=netlify-blobs`,
     `NETLIFY_PROJECT_ID` and a `postgres://` `DATABASE_URL` (PGlite would be a different database
     in every instance; the function refuses it). Each warm instance holds up to 2 Postgres
     connections (`FUNCTION_POOL_MAX`), so use the host's pooled connection string.
   - **AI still runs in the function** on the model `AI_ENGINE` names, bounded by the function's
     timeout; PRs 9 to 11 replace that with the queue. Until then Server AI on Netlify needs an
     `OLLAMA_URL` the function can reach, or `AI_ENGINE=none`.
   - **Warm instances reuse their app**, opened on the first request; a failed open (a missing
     setting, an unreachable database) is forgotten, so the next request tries again.

   **Unverified until a deploy preview:** that Netlify routes the `path` patterns as declared
   (`:book_id` in a function's `path`, and a `*` in the middle of an `excludedPath`, which the docs
   show only at the end), that the bundle (2.7 MB, with `pg` and PGlite) fits and starts, cold-start
   time, and the function timeout against the slowest routes (`/auth/register/verify`, which
   verifies a passkey, and `/users/sync`).

8. **Admin console as a Node function** on hosted Postgres. **Built, not activated.**
   - **Express is gone.** The console's handlers (about 4,000 lines) keep their Express shape over a
     small web-standard layer (`packages/admin/src/web/http.ts`: `adminRouter`, `AdminRequest`,
     `AdminResponse`), so the pages did not change but the app is a Hono app (`app.fetch`). The
     server serves it with `@hono/node-server` as before. The visitor's address (login limits) comes
     from the Node connection and `X-Forwarded-For` through `ADMIN_TRUST_PROXY` (the same walk
     Express made, with `node:net`'s `BlockList`), or from Netlify's `x-nf-client-connection-ip`.
   - **A site of its own.** The console answers `/*` and uses root paths (`/login`, `/groups`, ...),
     which the app's `/` and the API's paths would collide with, and an admin origin of its own
     keeps its cookie and CSP apart from the app's. So the console is a second Netlify site from the
     same repository whose `functions` folder is `src/netlify/console-function/` (that file alone),
     with `ADMIN_PUBLIC_URL` set to its address. A routing trick on one site (a base path, or an
     edge rewrite by host) was rejected: every page hard-codes root paths, and a rewrite's effect on
     the function's `request.url` cannot be checked without a deploy.
   - **Blobs across sites.** Netlify Blobs belong to a site, and the console needs the data site's
     (the book users' accounts, books and waiting devices through `BookUserDirectory`, and the secret
     box key that seals TOTP secrets). It gets them with the data site's `NETLIFY_PROJECT_ID` and a
     `NETLIFY_BLOBS_TOKEN` (a Netlify access token; a secret, read where used, not a server
     setting). The same variables let `npm run admin:setup` and `admin:reset-bootstrap` run against
     the hosted data and database from a laptop: the bootstrap admin is made by the existing wizard,
     not by the function.
   - **Connections:** the console holds up to 2 per instance like the API (a transaction needs a
     second beside a query it has not awaited), not the one per invocation the plan first said;
     `DATABASE_URL` should be the host's pooled string.
   - **Migrations at deploy, not at cold start:** `npm run db:migrate` (PR 7) belongs in the build
     command of the site that owns the data, ahead of the web build: `npm run db:migrate
--workspace packages/server && npm run build --workspace packages/web`, with `DATABASE_URL`
     set for builds. A failed migration fails the deploy, so the old functions stay live. PR 13
     writes the `netlify.toml`.
   - **Stop is not instant.** `createDatabaseJobControl` stores pause and stop in the database, which
     every instance reads before its next step, but cannot abort a step already running on another
     instance, and the loaded-models list is empty, until the HTTP job control of PR 10 or 11.
   - **Unverified until a deploy preview:** that the function bundle starts on Netlify (the console
     reads `admin.css` next to its source with `import.meta.url`, which a bundler may move, so the
     stylesheet may need inlining or `included_files`), that `NETLIFY_BLOBS_TOKEN` opens another
     site's Blobs as expected, and that `x-nf-client-connection-ip` is the visitor.
9. **AI queue data model.** Migration: `ai_workers` (name, a hashed secret made in the console,
   models, max concurrency, `status` `up | down`, `loaded_models`, `last_heartbeat_at`) and
   `ai_requests` (the queue: job and kind, payload, required model, optional `preferred_worker`,
   `queued | running | done | failed`, `claimed_by`, `lease_expires_at`, attempts, answer, steps).
   Console pages to add, disable and rotate the secret of a worker. `AiJobControl` becomes database
   state: stop and pause are already stored, and a worker sees them on its next heartbeat.
   **Built** (migration `0003_ai_queue`, `workers/`, `/workers`): see AGENTS.md "AI queue data
   model". Choices made here:
   - A request's `steps` are the existing `ai_job_steps` rows, which gain `request_id`, rather than
     a copy inside the request.
   - Workers are never deleted (disable one), so a request keeps its history; removing one by hand
     only clears `preferred_worker_id` and `claimed_by`.
   - Viewing workers is maintainer, changing them owner, both on `*` only: the secret is a
     credential that reads every job's prompts and answers, and a group's admin owns no infrastructure.
   - Nothing claims, leases or answers yet (PR 11), and `markStaleWorkersDown` is not scheduled
     yet; `createDatabaseJobControl` (PR 8) already is the database-only `AiJobControl`.
10. **AI worker.** A small Node program (`packages/ai-worker`) that runs next to each Ollama. It reuses
    `createOllamaRunner` and the prompts (`organize`, `interpretRecipe`), which move out of the sync
    server so a multi-prompt request is orchestrated where the model is. It polls
    `POST /ai/worker/claim` (a long poll, up to about 25 s, then 204), heartbeats every few seconds
    with its status, loaded models and queue depth, renews the lease of what it runs, and posts the
    answer with the steps it took (system prompt, prompt, tokens, timings) for `ai_job_steps`.
    **Built** (`packages/ai`, `packages/ai-worker`, `docs/ai-worker.md`). Choices made here:
    - The runner, prompts, their tests and the fake runner moved to a package of their own,
      `@recipe-book/ai`, which the server and the worker share. The server still runs AI itself
      until PR 11, through the same code.
    - The worker API (`/ai/worker/claim`, `/heartbeat`, `/requests/:id/answer`, `/release`) is on the
      server now, with a plain claim (queued, the model served, the job running, nobody else
      preferred, within the worker's concurrency), lease renewal on heartbeat, and
      cancel-on-pause/stop. Work stealing, lease expiry sweeps, enqueueing, and the license and token
      checks at enqueue and claim are PR 11. The heartbeat carries the running request ids instead of
      a separate renew call.
    - A worker that is told to stop, or is shut down, gives its requests back (`/release`) so
      another can take them without waiting for a lease.
    - The claim's wait is a loop that looks every second on the server, because a Netlify Function
      cannot be woken by an insert; its longest wait (25 s) must stay under the function's timeout,
      which is unchecked until a deploy.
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
    **Built** (`AI_ENGINE=workers`; docs/ai-worker.md). Choices made here:
    - **Opt-in by engine, so nothing breaks before PR 12.** `AI_ENGINE` gains `workers`. With
      `ollama` (the default) `POST /ai/*` still runs the model and waits, as the web app expects.
      With `workers`, the two steps answer 202 `{ request_id }` and `GET /ai/requests/:id` answers
      `{ state, answer? | reason?, error? }` (`shared/src/ai/aiRequests.ts`); the answer is exactly
      what the synchronous call would have returned. A step then needs a job (`job_id`).
    - **At enqueue:** the job must be running (else 409 `paused` / `stopped`), its license must be
      active with tokens left (`stepRefusal`), and a worker that is up for the model must exist
      (else 503 `unavailable`: fail now rather than wait). The request prefers the worker that has
      the model loaded, then the least busy (`pickPreferredWorker`).
    - **Stealing is in the claim query, not in a sweep:** a queued request whose preferred worker is
      down, disabled or has no heartbeat for `WORKER_STALE_MS` (30 s) may be claimed by any worker
      that serves the model, and so may a running one whose lease (60 s) ran out, up to
      `MAX_REQUEST_ATTEMPTS` (3) hand-outs. The first answer wins; the late worker's is dropped.
    - **At claim:** the license is checked again (ended or out of tokens fails the request with
      that reason). Pause and stop are read at the claim (the request waits) and at each heartbeat
      (a paused job's request goes back to `queued`, a stopped one's fails `stopped`); a waiting
      request of a job paused since is failed `paused` when the app polls it.
    - **`sweepAiQueue` (every 15 s on the Node server, inside the hourly sweep, and since PR 14
      while the app polls a waiting request):** marks silent workers down, fails a request that
      ran out of attempts, and fails one that waited `QUEUE_TIMEOUT_MS` (2 min) with no worker up
      for its model. A request's failure words are stored (`ai_requests.error_message`, migration
      0004).
    - The server still needs no model: `createQueueRunner` only reports whether a worker serves
      the model (`GET /ai/status` is `available` then) and the job's model is `OLLAMA_MODEL`.

12. **Web app: async AI.** **Built.** The wait lives in the shared `createUserServerApi` (`aiStep`),
    so the web app, the server's flow tests and any other client get it: a step that answers 202
    `{ request_id }` is polled at `GET /ai/requests/:id` every `aiPollMs` (1 s) until it is `done`
    (the answer is checked against the same schema as a synchronous one) or `failed` (the server's
    reason and words, so `paused` is still retried by the import dialog). A synchronous answer is
    taken as it is, so the app works against `ollama` and `workers` servers alike. Three dropped
    connections in a row end the wait; an abort ends it at once. The methods take an optional
    `onState` (`queued` | `running`), which `ImportAiProgress` shows as "Waiting for an AI worker on
    <server>…" while the request is queued. The server does not report a queue position, so there is
    no "(n ahead)". The original plan text follows. `UserServerApi` AI methods become submit + poll
    (`GET /ai/requests/:id`), still returning `ServerResult` so `ImportAiProgress` is unchanged apart
    from showing "Waiting for a server (n ahead)". Fake server in tests follows.
13. **Deployment and runbook.** **Built, not deployed.** `netlify.toml` (the app site),
    `netlify/console/netlify.toml` (the console's) and the runbook,
    [netlify-deploy.md](netlify-deploy.md). Choices made here:
    - **Our own bundling.** Netlify's bundler, given the TypeScript sources, wrote the workspace
      packages' compiled files over one another (seen with `netlify-cli` 25.6.1's
      zip-it-and-ship-it). `netlify/build.ts` makes each function one file with esbuild, which the
      tests load outside the repository, and the console's stylesheet goes with it
      (`included_files`).
    - **Off until asked.** The app site gets functions only with `CHEFE_BACKEND=on`, so merging the
      config leaves the web deploy as it was. Previews and branch builds get none without
      `CHEFE_BACKEND_PREVIEWS=on`, since they share the site's Blobs.
    - **One switch for the fallback:** `CHEFE_SYNC=function`, instead of editing `netlify.toml`.
    - **The migration is the build's last step**, in production only (`scripts/buildNetlify.ts`),
      not a `db:migrate` in the command: it needs the settings from the site, not a `.env`.
    - **A fix to PR 7:** the API function claimed `/recipes/*`, which would have answered a reload of
      a recipe's page in the app. It takes `/recipes/extract` now, and a test keeps every web route
      clear of every function.
    - CI's web preview is unchanged. `netlify dev` has not been tried.

14. **The nudge: an idle server costs next to nothing.** **Built.** A long-polling worker held a
    function running all month, and a job every minute kept the database awake. Now:
    - **The server calls the worker** when there is work, at an address the owner sets in the
      console (never one the worker reports, so a stolen secret cannot point the server elsewhere).
      The `POST` carries only a time signed with SHA-256 of the worker's secret, which is what the
      database holds; forging or replaying one makes a worker ask its own server for work, no more.
    - **The answer is a heartbeat**, so a quiet worker is known to be up when it matters. One that
      does not answer within 4 s is marked unreachable, and a request only it could run is refused
      at once.
    - **A nudged worker goes quiet** (it claims without waiting until there is nothing, then stops),
      checking in hourly. Whether it is nudged comes back on its heartbeat, so a worker with a port
      but no address in the console keeps polling.
    - **The app's polls are the queue's clock:** a waiting request nudges again every 10 s and runs
      `sweepAiQueue`. The every-minute function `queueSweep` is gone. A request nobody polls is
      ended by the hourly sweep.
    - **Workers that are nudged have no preference among them**: all serving the model are called,
      and the first claim wins. PR 15 adds the order.
    - **Open:** a worker that is asleep delays each new request by up to 4 s while others are awake.
      **Unverified until a deploy:** Netlify reaching a Tailscale Funnel address.

15. **Priority queue and waking. Built.** A **wake relay**
    (`packages/ai-worker`, `docs/ai-worker.md`) on an always-on machine stands at a sleeping worker's
    nudge address and wakes it through UpSnap when the server asks (a signed `x-chefe-wake` header
    beside the nudge). The server asks only when no worker serving the model is up, keeps the request
    queued while the machine starts, and gives up after the worker's wake timeout (90 s unless
    changed). Workers have a `priority`; the server tries them in that order, one at a time, and wakes one
    sleeping machine at a time, the next only once the one before has had its whole wake timeout
    (`reachWorkers`). Asking whether AI is available wakes only the first in order. The app says
    "Waking the AI worker …". What was wanted:
    - The admin puts the AI workers **in priority order**, each with its most requests at once and
      whether it **can be woken**.
    - A request goes to the highest worker on the list that is awake and has a free slot. Always-on
      workers take the load until they are full; **once every awake one is full, the highest
      priority sleeping one is woken, at once** (no waiting period first).
    - Waking is Wake-on-LAN, sent by an always-on machine on the sleeping one's network (`duke` for
      `bfg`): a worker program there with no model, only able to wake, nudged like any other.
    - With this, a request is accepted when the only worker that could take it is asleep and can be
      woken (today 503), it waits longer than 2 minutes, and the app says "Waking <worker>…". A
      machine to be woken sleeps rather than shuts down.

16. **"Advanced": choosing an AI worker in the app. Not built.** A collapsed "Advanced" section
    offers "Automatic" (the default, PR 15's order) or one worker, fetching every worker's status
    only when opened (ready, busy such as 1 of 2, asleep, unreachable). **A chosen worker overrides
    the priority**: the request waits for that one, wakes it if need be, and never moves to another;
    if it cannot be reached, that is an error. Everyone who can use AI sees the names and statuses
    (today only admins do). The app says "AI worker", since its "servers" are sync servers.

## Open questions

1. **Edge, or Node for sync?** Decided by PR 4's numbers.
2. **Worker preference.** Should a user or book be able to prefer a worker (a request then waits for
   it and is stolen only when it is down), or is any worker with the model fine for now? The queue
   supports both; the web app does not ask yet.
