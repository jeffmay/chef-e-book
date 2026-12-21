# Server Admin: AI Safety, Tracing and Licensing

The plan for server users, the admin console, groups, licenses and traced AI jobs. It is delivered
as a stack of pull requests (listed below); each one updates this document as it lands. It builds on
[`auth-plan.md`](auth-plan.md), whose "users" are the **book users** here.

## Context

Server AI (`/ai/organize-ingredients`, `/ai/interpret-instructions`) is open today: no login, no
record of who ran what, no way to stop a runaway model, no way to charge for it. The web app also
calls it only at the build-time `VITE_SERVER_URL`, outside the linked-server sessions it already has.

This stack adds:

- **Server users** in Postgres, which hold grants, groups, contacts and licenses.
- A first-run CLI wizard that creates the **bootstrap admin**.
- A server-rendered **admin console** on its own port, with password + TOTP login.
- Role/scope **grants**.
- **Groups** and **licenses**, which users request after verifying an email or phone.
- **Traced AI jobs** that can be paused, resumed and stopped.
- Web changes so AI runs through a linked, licensed server, with a "licensed" badge.

### Terms (decided)

- **Book user**: today's "user" (signed account log, devices, passkeys, book roles), in a Yjs user
  doc copied to each linked server. Book roles stay on book users.
- **Server user**: a per-server account in Postgres. It holds grants, group memberships, verified
  contacts and, through groups, licenses.
- **Link**: book user → server user. Each book user has at most one server user per server; a server
  user may have many book users.
- **Group**: server users who share licenses and AI usage (a family).
- **Bootstrap admin**: the server user the wizard creates, with `owner/*` and `is_bootstrap`. It
  cannot be deleted, demoted or disabled from the console. Its password and TOTP are reset only by
  `npm run admin:reset-bootstrap`. It is meant for break-glass use only.
- An "admin" is not an account type. It is any server user with a grant, plus the bootstrap admin.

### Decisions already made

- The admin app runs in the same process as the sync server, on its own `ADMIN_PORT`. It shares the
  stores and the live AI job registry.
- Verification codes go out through a `ContactDelivery` interface. Only a `console` implementation
  for now.
- Grants are written `role/*`, `role/group:<id>` or `role/server_user:<id>`. The four roles rank
  monitor < maintainer < manager < owner.
- Grants are unioned to the widest scope: for each target, the effective role is the highest role
  among the grants that cover it.
- In docs and UI, "user" becomes "book user" now. In code, `BookUserId` is added as an alias of
  `UserId`, and everything new uses `ServerUser*`. Wire paths and storage keys (`/users`,
  `user-<id>`) stay as they are. The mechanical rename of existing identifiers is a later, separate
  PR.

### Design decisions

- **New package `packages/admin`** holds the Postgres domain (db, migrations, server users, grants,
  groups, licenses, jobs) and `createAdminApp`. The server depends on admin, never the reverse.
  Admin reaches book-user data through an injected `BookUserDirectory` interface that the server
  implements over `UserRepository` and `BookAccessRepository`.
- **Postgres access** goes through a thin `Db` interface (`query`, `transaction`) with two
  adapters:
  - `pg`, for `postgres://` URLs.
  - `@electric-sql/pglite`, for `pglite://./data/admin-db` (the zero-setup default for
    `npm run server`) and `memory://` (tests).
  - Every row is validated with ArkType, so there are no `as` casts.
  - Migrations are numbered `.sql` files in `packages/admin/migrations/`, run on start under an
    advisory lock and recorded in `schema_migrations`.
- **HTML** is built with an `html` tagged template that escapes every value, with `raw()` for
  trusted fragments. It uses no JSX, because the server runs under Node type stripping.
  - Pages are plain forms with POST-redirect-GET. Filters are GET query parameters.
  - No client JS is needed.
  - The CSS is ported from `packages/web/src/styles/global.css`: e-ink black and white, the same
    handwritten and monospace fonts, `--row-action-size`, ✎/✕/↩/✔︎ glyphs, and `.field-error`.
- **Password**: argon2id with server-strength parameters, through `@noble/hashes`, like
  `shared/src/crypto/shortPassword.ts`.
- **TOTP**: RFC 6238 (SHA-1, 30 s, 6 digits, ±1 step), built with `@noble/hashes` HMAC.
  - The TOTP secret is encrypted with AES-256-GCM (`node:crypto`). Its key is a seed kept in the
    existing `server_keys` store and created on first start.
  - QR codes come from the `qrcode` package: a terminal string for the wizard, SVG for the console.
- **Console sessions** use an opaque token: only its hash is stored, and it lives in an `HttpOnly`,
  `SameSite=Strict` cookie scoped to the admin origin.
  - Every POST carries a per-session CSRF token and is checked against `Origin`.
  - Logins are rate-limited per username and per IP, with lockout.
- **Admin audit log** (`audit_log`): every console write and every AI job state change records who,
  what, target and when. It fits the "safety and tracing" goal and is shown in the console.
- **"Authorize devices" deviation**: the server cannot sign `add_device` (by design, no server can
  change an account). So managers can see a book user's pending device requests and decline them,
  but approving still needs one of the user's devices.

## Data model (Postgres)

```
server_users(id, username unique, password_hash?, totp_secret_enc?, totp_confirmed_at?,
             is_bootstrap, created_at, created_by?, disabled_at?)
server_user_links(book_user_id PK, server_user_id, linked_at, linked_via license|code|admin)
link_codes(code_hash PK, server_user_id, created_by, expires_at)
setup_tokens(token_hash PK, server_user_id, expires_at)        -- password + TOTP enrolment
grants(id, server_user_id, role, scope_kind global|group|server_user, scope_id?, granted_by, created_at)
book_users(id PK, username?, created_at, last_seen_at)         -- projection, written by the sync server
groups(id, name unique, created_at, created_by)
group_members(group_id, server_user_id, added_at, added_by)
contacts(id, server_user_id, kind email|phone, value, verified_at?, code_hash?, code_expires_at?, attempts)
license_kinds(id, name unique, description, max_jobs_per_month?, max_tokens_per_month?,
              max_concurrent_jobs?, created_at, retired_at?)   -- seeded: "unlimited", no limits
group_licenses(id, group_id, license_kind_id, starts_at, ends_at?, granted_by, request_id?)
license_requests(id, server_user_id, book_user_id, license_kind_id, contact_id, status
                 pending|approved|declined|withdrawn, created_at, decided_at?, decided_by?)
ai_jobs(id, kind organize_ingredients|interpret_instructions, book_user_id, server_user_id,
        group_id, license_id, book_id, book_name?, model, state running|paused|stopped|done|failed,
        created_at, updated_at, prompt_tokens, answer_tokens, results_deleted_at?)
ai_job_steps(id, job_id, system?, prompt?, answer?, error_reason?, total_ms, load_ms,
             prompt_tokens, answer_tokens, started_at, finished_at)
admin_sessions(token_hash PK, server_user_id, csrf_token, created_at, expires_at, ip)
audit_log(id, actor_server_user_id?, action, target_kind, target_id, detail jsonb, at)
```

Datetimes are `bigint` epoch milliseconds, matching the `number.epoch` rule.

## Permissions (`packages/admin/src/permissions/`)

- `Grant`, `Scope` and `AdminRole` are Companions, and `parseGrant("manager/group:abc")` reads the
  written form.
- `roleOn(grants, target)` gives the highest role among the grants that cover the target:
  - **Server user**: covered by `*`, by `server_user:<id>`, and by `group:<g>` for any group it is in.
  - **Book user**: covered by whatever covers its linked server user; only `*` if it is unlinked.
  - **Group**: covered by `*` or `group:<id>`.
  - **Job**: covered by whatever covers its billed group or the server user who started it.
  - **Global objects** (license kinds, admin list): covered by `*` only.
- `can(grants, action, target)` uses one action table:

| Action                                                                                                | Minimum role on target                              |
| ----------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| see username and id                                                                                   | monitor                                             |
| see book user detail: devices, passkeys, linked servers, book roles                                   | monitor                                             |
| see contacts and grants                                                                               | manager                                             |
| pause, resume or stop a job; decline a device request                                                 | maintainer                                          |
| delete job results; manage group members; assign a license; approve a license request; link or unlink | manager                                             |
| remove a book user's data from this server                                                            | manager                                             |
| remove a server user                                                                                  | manager (owner if the target holds any owner grant) |
| edit license kinds                                                                                    | manager on global                                   |

- `canGrant(granter, role, scope)`: the granter needs `owner` on a `group:` or `*` scope that
  contains the new scope. `owner/server_user:x` cannot create admins.
  - Changing or removing someone who holds owner grants needs owner on every scope those grants
    cover.
  - The bootstrap admin is always refused.
- A monitor's pages render only username and id, enforced in the view helpers rather than per page.

## Pull requests

Status: 8 of 8 done (the Postgres foundation; server users, grants and the bootstrap admin; the console shell; the directory and groups; licenses; AI jobs; web AI through linked servers; web licenses and the badge). Each is on its own branch, stacked on the one
before.

Every PR runs typecheck, test, format, lint and `graphify update .`. It updates `AGENTS.md`
(architecture, data model, testing), `PROJECT_SUMMARY.md` and `docs/server-admin-plan.md` (its
status), and adds `.env.example` entries along with their template tests.

**1. `server-admin-01-plan-and-db`: plan, terminology, Postgres foundation**

- `docs/server-admin-plan.md` (this document).
- "Book user / server user" terms in `docs/auth-plan.md` and `AGENTS.md`.
- `BookUserId` alias in `shared/src/types/account.ts`.
- New `packages/admin` (package.json, tsconfig, vitest, eslint): `db/` (`Db`, `pgDb`, `pgliteDb`,
  `openDb(url)`), the migration runner, and `0001_init.sql` with the tables above.
- Config: `DATABASE_URL` (default `pglite://./data/admin-db`). The sync server opens and migrates
  it on start.
- Tests: migrations are idempotent and safe under concurrent runs; every adapter test runs on both
  PGlite and `pg` (through `@electric-sql/pglite-socket`, so no Postgres install is needed).
- **Done.** After review: the server and admin packages declare the workspace packages they import;
  a database that cannot be migrated ends the server with one line saying why, not a stack trace;
  and the one-transaction limit on migrations is written down (`CREATE INDEX CONCURRENTLY` and
  the like need `migrate` changed first).

**2. `server-admin-02-server-users-and-grants`: accounts, grants, bootstrap**

- `serverUsers/` repository; `crypto/password.ts`, `crypto/totp.ts` and `crypto/secretBox.ts`.
- `permissions/` (above), with table-driven tests covering the union and allowance examples from
  the spec.
- `bootstrap/wizard.ts`:
  - On start with no bootstrap user and a TTY, readline asks for a username and a password (twice),
    shows the terminal QR and `otpauth://` URI, and confirms one code before saving.
  - Without a TTY, the admin port stays closed and a log line says to run `npm run admin:setup`.
- Scripts `admin:setup` and `admin:reset-bootstrap`.
- `server/src/index.ts` opens the db, runs migrations and the wizard, then listens on `PORT` and
  `ADMIN_PORT` (3002, config `ADMIN_PORT`, `ADMIN_PUBLIC_URL`).
- Extend `startup.test.ts` to boot both under plain `node` with `memory://` and a pre-seeded
  bootstrap.
- Also: `0002_totp_last_step.sql` records the TOTP step each server user last used, so a code
  works once; the console app answers only `/healthz` until PR 3.
- **Done.** After review: two servers starting together on one database no longer race.
  `createBootstrapAdmin` takes an advisory lock, and turns a unique violation into the refusal its
  checks would have given (a server whose wizard lost the race opens the console). The secret box
  key is written with a create-only `saveIfAbsent` that every store engine now has, so instances
  starting together share one key rather than the last one's overwriting the rest.

**3. `server-admin-03-console-shell`: console UI, login, admins**

- `admin/src/web/html.ts` (escaping template), `layout.ts` (nav + e-ink CSS served from
  `/assets/admin.css`), `sessions.ts`, `csrf.ts`, `audit.ts`.
- Pages: `/login` (username, password, TOTP), `/logout`, `/setup/:token` (set password, enroll
  TOTP), `/` (overview), `/admins`.
  - `/admins` lists server users with grants, their groups and licenses (manager).
  - It can grant or revoke within the actor's allowance, and "Create admin" makes a server user
    with a setup link (owner only).
- Only server users with at least one grant can log in.
- Tests: supertest through `createAdminApp`, a deterministic TOTP clock, and checks for CSRF and
  origin refusal, lockout and escaping.
- **Done.** As built: CSRF and the origin check live in `adminRequest.ts` (`allowChange`), the
  lockout in `attemptLimiter.ts` (in memory: 5 failures per username, 20 per address, 15 minutes),
  and the audit writes reuse `audit/auditLog.ts`. "Create admin" is the same form as giving a role:
  an unknown username becomes a new server user, put in the grant's group when the grant is over a
  group, so an owner of a group makes admins only inside it. An admin who still needs setup, or any
  admin the actor may manage, can be given a new setup link. Groups show on `/admins`; licenses join
  them in PR 5. An `/audit` page (any role over `*`) shows the latest 200 entries.
- After review: a cookie that is not valid percent-encoding counts as none instead of failing
  every page. `allowChange` now always needs the session, and login and setup links use
  `allowChangeBeforeLogin` (the origin check alone), so a new form without a session has to
  choose it by name. `ADMIN_TRUST_PROXY` (default `loopback`) names the proxies whose
  `X-Forwarded-For` the address lockout believes, so admins behind one proxy are not one address.
  The lockout stays in memory, per instance.

**4. `server-admin-04-directory-and-groups`: book users, server users, links, groups**

- Sync server writes the `book_users` projection (on register, user sync and login) through an
  injected `AdminHooks`. `BookUserDirectory` reads user docs, pending device requests and book
  roles (`BookAccessRepository` user index).
- Sync server API:
  - `POST /server-user/link-codes`: an already-linked book user makes a one-time code.
  - `POST /server-user/link {code}`: the other book user, logged in with a passkey, redeems it.
  - `DELETE /server-user/link`.
- Console pages:
  - `/book-users` (filter by username or id, group, licensed) and `/book-users/:id`: detail,
    device-request decline, and remove from this server. Removing deletes the user doc, username
    reservation and book roles. Books where they are the only owner are listed in the confirmation
    and removed from this server.
  - `/server-users` and `/server-users/:id`: linked book users, groups, grants, contacts,
    link/unlink, and remove.
  - `/groups` and `/groups/:id`: members as an expandable list, add a member by username or
    verified contact, remove, create a group (creator joins), and join (manager on it).
- **Done.** As built:
  - `GET /server-user` says which server user the caller is linked to. Codes are 10 characters of
    Crockford base 32 (shown `ABCDE-FGHJK`, typed in any case), hashed, one use, 15 minutes; five
    wrong codes lock a book user out for 15 minutes. A console admin can also make a code for a
    server user, or link a book user to an existing or new server user directly.
  - Removing a book user also clears their waiting device requests and passkey counters. A token
    they still hold can neither refresh nor sync a book (`/sync` and `/oauth/token` refuse a user
    whose document is gone), so they cannot come back as a book's first owner.
  - Adding a server user to a group needs manager on the group and on the server user, unless
    they are a newcomer (no group, no role): joining a group hands its admins power over them.
    Making groups needs manager on `*` (`create_groups`). Adding by verified contact, the
    "licensed" filter and contacts on the server user page came in PR 5.
  - After review:
    - `directory.remove` answers with the books it deleted, and the audit records those, not what
      the confirm page expected (an owner added in between keeps the book).
    - Removing a book user also takes back their waiting requests for a role. The per-user index
      now names requesters as well as members; a request already waiting before that is not in
      it, and stays until an owner answers it.
    - A username another admin makes between a page's lookup and its insert answers 409 rather
      than 500 (`isUsernameTaken`), when linking to a new server user and when giving a role.
    - An expired link code says so, and does not count towards the five-wrong-codes wait.
    - The book user and link repository tests and the directory page tests run on both
      adapters; `loadGrantee` replaces the grantees pages built inline.

**5. `server-admin-05-licenses`: kinds, contacts, requests**

- License kinds: "unlimited" is seeded, and `/license-kinds` edits them (manager on global).
  `group_licenses` covers past and present licenses, and `/groups/:id` assigns or ends them.
- `contacts/`:
  - `ContactDelivery` interface with the `console` implementation (`CONTACT_DELIVERY=console`;
    `CONTACT_OUTBOX_FILE` lets e2e read codes).
  - 6-digit codes, hashed, valid 10 minutes, 5 attempts, rate-limited sends.
- Sync server API:
  - `GET /licenses/kinds`, `POST /contacts` and `POST /contacts/verify`.
  - `POST /licenses/requests {license_kind_id, contact_id}`, `GET /licenses/requests/mine` and
    `DELETE`.
  - A request from an unlinked book user creates a server user named after the book username and
    links it (`linked_via: license`).
- Console `/license-requests`: approve or decline (manager). Approving a personal license creates
  the group named after the username, adds the server user and starts the license.
- `/users/me` gains `server_user: {id, username, licensed, licenses}`, and
  `GET /books/:id/access` members gain `licensed`.
- Shared wire types go in `shared/src/licenses/`, along with new `UserServerApi` methods.
- **Done.** As built, with these changes to the plan:
  - The book user's endpoints sit on the existing `/server-user` router rather than new top-level
    paths: `GET /license-kinds`, `GET|POST /contacts`, `POST /contacts/:id/verify`,
    `DELETE /contacts/:id`, `GET|POST /license-requests`, `DELETE /license-requests/:id`. The
    licenses come back on `GET /server-user` (`licensed`, `licenses`), not on `/users/me`.
  - The server user is made for a book user's **first contact**, not their first request:
    contacts belong to server users, and a request needs a verified contact. It is named after
    the username, with `-2`, `-3` … when that is taken. `ensureServerUser` (in the admin
    package) holds an advisory lock on the book user for its transaction, so first contacts sent
    at once make one server user. It tries each name with `insertServerUserIfFree`, so a name
    someone takes meanwhile moves on to the next number instead of failing. If an admin links the
    book user from the console in between, that link wins and the new server user is deleted.
  - At most five codes are sent per book user in 15 minutes (`AttemptLimiter`, per instance). A
    second request withdraws the server user's earlier pending one.
  - Approving into a new personal group needs `create_groups` (manager on `*`), since nobody else
    reaches the group it makes; into a group the server user is in, `assign_license` on it. The
    group is named after the server user (`name (2)` … when taken).
  - Groups take members by username or by a verified email or phone that exactly one server user
    has. `/book-users` filters "Licensed only" and tags licensed rows; `/server-users/:id` shows
    a "Server AI" section (running licenses, the latest requests, and contacts for managers).
  - `AI_REQUIRE_LICENSE` and `AI_JOB_RETENTION_DAYS` are already in the config (the
    `.env.example` test lists every setting); PR 6 reads them.
  - ArkType's `.or("null")` came out as `any` once a type grew large under TypeScript 7, which
    hid a missing field. Every nullable is now written `.or(type.null)`.

**6. `server-admin-06-ai-jobs`: gating, tracing, control**

- `/ai/*` (except `/status`) requires `createAuthenticate(..., true)`. It resolves
  token → book user → server user → group with an active license. Without one it returns 403
  (`reason: "unlicensed"`) with how to get one. `AI_REQUIRE_LICENSE` defaults to true.
- `POST /ai/jobs {kind, book_id, book_name?, group_id?}` → `{job_id}`. The license limits are
  checked here (`over_limit`). Step endpoints take `job_id`.
- `GenerateObjectRequest` gains an optional `trace` callback. The Ollama runner reports
  `total_duration`, `load_duration`, `prompt_eval_count` and `eval_count`, which are stored per step
  together with the system prompt, prompt, model and answer.
- `AiJobRegistry` holds an AbortController per running step:
  - **Pause**: the step in flight finishes, and later steps answer 409 `paused`.
  - **Resume**: steps run again.
  - **Stop**: aborts the step in flight, and later steps answer 409 `stopped`.
  - State lives in Postgres, so other instances follow it at the next step.
- `AiFailureReason` gains `paused`, `stopped`, `unlicensed` and `over_limit`.
- Console:
  - `/jobs`: active and past, filtered by state, kind, group or user, with a live `GET /api/ps`
    panel (model, size, VRAM, expiry).
  - `/jobs/:id`: steps with prompt, model, context and timings. Pause, resume and stop need
    maintainer; delete results (clears prompts and answers, keeps usage) needs manager.
- `AI_JOB_RETENTION_DAYS` (30) purges prompts and answers hourly.
- **Done.** As built, with these changes to the plan:
  - `/ai/status` stays open, and the two steps take an optional login: what they need comes
    from the `job_id` in the body (the caller's own job, else 404). `POST /ai/jobs` needs a login.
    `POST /ai/jobs/:id/finish { failed? }` lets the app end a job; one it leaves running is marked
    done by the hourly sweep after 10 minutes without a step, and stops counting against
    "at once" limits then too.
  - The limits: jobs a month and jobs at once are checked when a job starts (429
    `over_limit`), tokens a month before every step. Months are calendar months in UTC. A
    book user in several licensed groups gets the first (by name) with room left, unless the
    request names `group_id`.
  - A job stores no text of its own: each step does. Deleting results clears every step's
    system prompt, prompt and answer, and a step still in flight then stores none either.
  - `AiJobRegistry` lives in the server; the console reaches it through the admin package's
    `AiJobControl` interface (`stop`, `loadedModels`, `model`), passed to `createAdminApp` as
    `jobControl`. The `/api/ps` panel is `AiRunner.loadedModels()`.
  - With `AI_REQUIRE_LICENSE=false` a step without a job runs untraced as before, and a job
    may start without a license (it is still traced and can be paused). Without an admin
    database the router is open, as before this stack.
  - The server user page links to that server user's jobs (`/jobs?server_user=<id>`).
  - After review: the job lifecycle is one table of events (`AI_JOB_TRANSITIONS`: `pause`,
    `resume`, `stop`, `finish`, `fail`), which the console, the finish route and the sweep all
    use. An FSM library (XState, Machina) was considered and not taken: the state lives in a
    Postgres row that several instances change, so each transition must be a conditional
    `UPDATE` either way, and five states with five events need no interpreter. A job is admitted
    and created in one transaction under an advisory lock on its group, so jobs started at once
    cannot overrun the job and "at once" limits. The token limit stays soft (checked before a
    step, counted after), and a failed step counts the tokens the model reported using.

**7. `server-admin-07-web-ai-through-servers`: web AI via linked servers**

- `server/serverAiClient.ts` goes through `createUserServerApi` (cookies, `X-Chefe-User`, one
  refresh) for a chosen linked server, instead of `SERVER_URL`.
- `useServerAiStatus` reports, for each linked server, `/ai/status` and the license from
  `/users/me`.
- `ImportOptionsStep` picks a licensed server, and shows a selector when there is more than one.
- `ImportModal` creates a job per run (with `book_id` and name).
  - On `paused`, `ImportAiProgress` shows "Paused on the server" and retries every 15 s.
  - `stopped`, `unlicensed` and `over_limit` end the run with the reason. Skip and Back still work.
- `VITE_SERVER_URL` stays only as the default address in the link form.
- Tests: `fakeUserServer` gains the license, job and pause endpoints. `ImportModalAi.test.tsx`
  covers server choice, pause and resume, stop and unlicensed.
- **Done.** As built, with these changes to the plan:
  - One job per kind of work rather than per run, because a job's kind is what the console
    filters and limits count; a run that organizes and interprets starts two. Each is started
    before its first step and kept across Retry.
  - `/ai/status` says `jobs` and `license_required`, so the app starts jobs only where the server
    runs them; the license comes from `GET /server-user` (PR 5's endpoint), not `/users/me`.
  - The AI options are offered whenever a server is linked, and say why each server that cannot
    run AI for the user cannot (not licensed, logged out, model unavailable); "Check again"
    stays.
  - A job left open when the dialog moves on is finished (failed after an error); a stopped job
    needs no finishing.

**8. `server-admin-08-web-licenses-and-badge`: requesting licenses, badge, terms**

- `LinkedServers` gains a "Server AI" section for each server:
  - The license state.
  - "Request a license": pick a kind, add an email or phone, enter the code, submit; then
    pending, approved or declined, with withdraw.
  - "Link to an existing server user": enter a code. A linked user can make a code.
- `LicensedBadge` component (a "⚡️" whose tooltip says "Server powered! (can use AI features)") appears next to the username
  in `UserMenu`, `SelectUserPage` and the `BookServers` member rows.
- UI text says "book user" where it means the account.
- Component tests for each, and `e2e/ServerAdmin.spec.ts`:
  1. A pre-seeded bootstrap admin logs in with a computed TOTP.
  2. A book user links a server and requests a license, verifying a code read from the outbox file.
  3. The admin approves.
  4. The badge appears, and an AI import runs and shows up in `/jobs`, where pause and resume
     work.
- **Done.** As built, with these changes to the plan:
  - `BookServers` had no member rows, so Sharing now lists a member's fellow members (name,
    role, badge) from `GET /books/:id/access`.
  - The user picker caches `licensed` in `chefe_users`, since nobody is signed in there to ask a
    server.
  - "Book user" replaces "user" on the user picker and in the new license section; elsewhere
    "your account" still reads naturally and stays.
  - The end-to-end test runs its own server (`testing/e2eServer.ts`, ports 3011/3012) through a
    new `startServer` shared with `index.ts`, with a fake model and a bootstrap admin seeded from
    test credentials. The import finishes its job before the admin looks, so it checks the job
    and its traced step rather than pausing it; pause and resume are covered by the console's
    and the dialog's tests.
  - Running it under the dev server's StrictMode found that a job could be started twice (and
    one left running) and that three components dropped results after StrictMode's remount;
    both are fixed, with tests.

**Later (separate, not in this stack):** the mechanical code rename `User*` → `BookUser*`, and
real SMTP, SMS and webhook `ContactDelivery` implementations.

## Reuse

- `createAuthenticate`, `authOf` and `SESSION_USER_HEADER` (`server/src/middleware/requireUser.ts`).
- `KeyedLock` and `EphemeralStore` (`server/src/coordination/`, behind `Coordination`) and
  `AttemptLimiter` (`admin/src/web/attemptLimiter.ts`), for rate limits.
- `UserRepository`, `DeviceRequestStore`, `BookAccessRepository` and `BookService`, behind
  `BookUserDirectory`.
- `createDocumentStore(engine, "server_keys")`, for the TOTP encryption seed.
- `createUserServerApi` and `fetchTransport` (`shared/src/account/serverApi.ts`,
  `web/src/server/userServerClient.ts`).
- `testing/testServer.ts`, `testTransport.ts` and `softAuthenticator.ts` for server flow tests, and
  `fakeUserServer.ts` for web tests.
- `Companion`, `EnumCompanion`, `stableId` and `fixedId` from shared; `isInvalid`/`validate` from
  `shared/src/yjs/validation.ts`.

## Verification

- Per PR: `npm run typecheck && npm test && npm run format && npm run lint && graphify update .`.
  - Admin tests run on in-memory PGlite.
  - Server flow tests drive `createApp` + `createAdminApp` together.
  - The startup test boots both ports under plain `node`.
- Manual, after PR 3: `npm run server` in a TTY completes the wizard. Scan the QR into an
  authenticator, log in at http://localhost:3002, and check the e-ink styling with Playwright at
  1404×1872.
- After PR 6: with Ollama running, run an organize import from the web, watch it in `/jobs`, and
  pause, resume and stop it. Check the steps record prompt, model and token counts.
- After PR 8: `npx playwright test e2e/ServerAdmin.spec.ts` covers the whole path, from bootstrap
  login to an approved license, the badge, and a traced AI job.
