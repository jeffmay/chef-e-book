# Project: Recipe Book

## Project Description

A local-first single-page web app for creating and managing recipes, with optional cloud sync. Built on Yjs for real-time collaborative state, with a greyscale e-ink compatible UI and aesthetic (2D wireframe, handwritten style), optimized for the 1404 x 1872 pixel screen of the [PineNote](https://pine64.org/devices/pinenote/) using greyscale e-ink tablet, focused on touch/click interactions using a stylus over a physical keyboard (the optional Wacom EMR pen also reports hover, which may be used for styling) and supporting black & white with dithering mode for optimal performance.

## Code Conventions

- Prettier for formatting
- The sync server runs `.ts` files with plain `node` (type stripping only), so server and shared code must use erasable syntax: no constructor parameter properties, enums or namespaces with values (`erasableSyntaxOnly` makes `npm run typecheck` catch them), and relative imports keep their `.ts` extension. `packages/server/src/__tests__/startup.test.ts` boots the server under `node`
- ESLint for linting
- Functional components with hooks for React
- Companion objects to define named and branded `arktype` schemas
- Prefer `const x = ... as const satisfies X` over `const x: X = ...` for global constants and in test code, so the IDE shows the actual values on hover while the type is still checked. Keep the annotation where that does not work:
  - the value is not a literal (a call, `new Set(...)`, a function, `null`) or is an empty `[]` / `{}`
  - it implements an interface (adapters, fakes, `*Deps` objects): `satisfies` would narrow its method signatures to the implementation's
  - the code changes it later, or reads an optional property the literal leaves out
  - it is a lookup table indexed by any `string`
  - it is exported and `npm run typecheck` reports that the inferred type cannot be named
- Use `ReadonlyDeep<*>` for all input types whenever possible
  - React props types should always be defined as `ReadonlyDeep<{...}>`.
  - Use `type *Props = ReadonlyDeep<{...}>` over `interface *Props { ... }` except for `*Store` types returned from `use*Store` functions.
  - Non-props type `X` should be defined as mutable and functions should always take `ReadonlyDeep<X>` as input.
  - Functions that return types should always return them as mutable when possible.
- Optimize for the 1404 x 1872 pixel e-ink screen of the PineNote in Black & White mode with dithering
  - Never use animations
  - Text should only be full black or white (not grey)
  - Avoid placeholder text
  - Backgrounds can use grey (rendered with dithered dots), but should favor solid black or white
  - Always leave at least 468 pixels of blank space for the on-screen keyboard at the bottom of every page
- 2-space indentation
- Naming:
  - TitleCase for components, classes, and enum type names
  - camelCase for function names (including hooks, event handlers, and utility functions)
  - snake_case for data: object/interface field names, Yjs map keys

## Developer Setup

Requires Node `^22.22.2 || ^24.15.0 || >=26` (`engines` in `package.json`; React Router 8 and jsdom set the floor). `.nvmrc` picks the version CI uses.

First-time setup (installs external tools like `graphify`):

```
npm install
npm run setup
```

`npm run setup` runs `scripts/setup.mjs`, which installs `uv` (if missing) and then `uv tool install --python 3.12 --upgrade graphifyy` (pinned because tree-sitter has no wheels for the newest Pythons; override with `GRAPHIFY_PYTHON`). On Linux, WSL and macOS it hands over to `scripts/setup.sh`; on Windows it does the same steps itself with `winget`, because plain `bash` there is the WSL launcher, which fails without a distro. The `graphify` command is used to maintain the knowledge graph at `graphify-out/`.

### Dependency notes

- **TypeScript is installed twice.** `@typescript/native` is TypeScript 7 and provides `tsc` (what `npm run typecheck` runs). The package named `typescript` is an alias of `@typescript/typescript6`, because typescript-eslint and other tools still need the compiler API that TypeScript 7 does not ship. Drop the alias once they support 7.
- **`primereact` stays on 10 and `primeicons` on 7.** PrimeReact 11 and PrimeIcons 8 moved from MIT to the commercial PrimeUI license (a license key is required, with a free tier for those who qualify), and PrimeReact 11 is an unstyled rewrite. Do not bump either without the user's agreement.
- **ArkType 3** cannot type a Type built from a generic parameter, so generic helpers use an overload or `.as<T>()` (see `types/enums.ts`, `types/sets.ts`, `types/ids.ts`). Errors are read with `errors.summary`; `ArkErrors` is not an array. Write a nullable as `.or(type.null)`, never `.or("null")`: under TypeScript 7 the string form infers as `any` once the type is large, which hides missing fields.
- **Vite pre-bundles a fixed list** (`optimizeDeps.include` in `packages/web/vite.config.ts`). A dependency Vite finds only as the app runs makes it reload the page, which loses what was typed and fails e2e specs on a cold start. When `DEBUG=vite:deps` reports "new dependencies found", add them; a package only `shared` depends on is written `@recipe-book/shared > name`, so the copy `shared` uses is the one bundled.
- **Server settings** are validated with ArkType directly (`parseServerConfig` in `packages/server/src/config.ts`). Importing it reads nothing: a server or script takes the process's settings from `envConfig.ts`, so a Netlify build never fails over a setting it does not use.

### Local settings (`.env`)

Each package has its own template, listing its variables and pointing at the code that holds the defaults: [`packages/web/.env.example`](packages/web/.env.example) (read by Vite from that folder, not the repository root) and [`packages/server/.env.example`](packages/server/.env.example) (read by the server's `dev` script with `--env-file-if-exists`; `start` takes the real environment only). Copy a template to `.env` beside it. A new variable goes in its template too; a test in each package checks that.

## Common Development Tasks

Run the following in order before every commit:

```
npm run typecheck     # Typecheck all files
npm test              # Run all tests
npm run format        # Run the autoformatter on all files
npm run lint          # Run the linter on all files
graphify update .     # Update the /graphify-out directory after changes
```

The app is running at http://localhost:5173, and you can use the Playwright MCP to access it.

Turn a scraped recipe dataset into a file the Import button reads (see [Recipe Ingest](#recipe-ingest-packagessharedsrcingest)). Name the files; there is no default glob, so a generated `_folder.json` can never be read back in:

```
npm run parse:datasets -- datasets/recipes_sample_20261124.csv   # writes datasets/recipes_sample_20261124_folder.json
```

The `datasets/` folder is git-ignored: the raw scraped data and the files generated from it live in private cloud storage, never in the repo. Tests build their own small synthetic CSV inline.

### AI pull request review (`.github/workflows/ai-review.yml`)

Sends a pull request's diff and this file to a model on OpenRouter and posts the answer as a comment. It runs when a pull request from this repository is opened or marked ready, when an owner, member or collaborator starts a comment with `/review` (the rest is guidance), and by hand. It replaced a third-party action whose model had a shell: a stranger's comment made it publish the API key. So **the model gets no tools**, only the step that sends the prompt has `OPENROUTER_API_KEY`, nothing from the pull request is checked out or run, and no third-party actions are used. When the first model (`MODEL`) does not answer, `FALLBACK_MODEL` is asked. Comment-triggered runs use the copy of the workflow on `main`.

`/opencode` (`opencode.yml`) does give its model a shell, so it is limited to the same people, has a read-only token, and must never be given a secret.

## Rules

- ALWAYS use relative paths over absolute paths to avoid needing to prompt me for access.
- MUST ALWAYS run `npm run typecheck`, `npm test`, `npm run format`, `npm run lint`, and then `graphify update .` for all files before commiting code changes.
  (This is handled automatically by husky pre-commit-msg hook)
- MUST NEVER commit changes to the `main` branch.
- MUST ALWAYS commit all completed work to a kabob-case named feature branch with a comprehensive git commit message using [gitmoji](https://gitmoji.dev/) where applicable.
- MUST ALWAYS keep CLAUDE.md up-to-date with file structure, architecture, testing, and data models.
- MUST ALWAYS keep PROJECT_SUMMARY.md up-to-date with any changes to completed features and future development goals.
- MUST ALWAYS write unit tests for all changes.
- MUST NEVER skip unit tests using early returns. Instead, ALWAYS provide a test fixture with values that meet the test pre-conditions when initializing the game state or throw something on unexpected state to satisfy the type checker.
- MUST ALWAYS write component tests for all view changes.
- MUST NEVER leave React "not wrapped in act(...)" warnings in tests. When rendering doc-backed hooks/components, flush mount-time async state updates inside `act(...)` (e.g. `await flushAsyncEffects()` from `src/testUtils.ts`), and wrap any mid-test external Yjs mutations in `act(() => ...)`. See [Flushing async state updates inside `act(...)`](#flushing-async-state-updates-inside-act) under Testing Architecture.
- MUST NEVER use the `as` keyword to cast a type without validating every field in the type. (`as const` is not a cast and is encouraged; see Code Conventions.)
- MUST ALWAYS use `Companion` (or subclass) constants with the same name as the `type` and an `arktype` schema that is used to derive the type definition (using `typeof X.type.infer`).
- MUST ALWAYS use `arktype` for runtime validation over hand-rolled validation functions.
- MUST NEVER use the `in` keyword to test for the existance of a property on a union type. Instead, use the proper type union discriminator field to narrow the type to the desired type or interface.
- MUST NEVER use the `any` type. Instead, try your best to define a strict generic type. If you are adding type information to something that does not allow passing the type information along (such as deserialization or APIs that return untyped data), then use a specific function to validate and cast the object as the expected / provided type. Or, as a last resort, use the `unknown` type instead.
- MUST ALWAYS use `ReadonlyDeep<*>` for function inputs unless it would be meaningless.
- MUST ALWAYS use double quotes ("") for constant strings, unless the string itself contains double quotes, in which case, you should use single quotes ('"'), unless the string contains both double and single quotes, in which case use backticks (`"''"`).
- MUST ALWAYS use responsive design to ensure that the elements never require horizontal scrolling, while maximizing use of horizontal space for mobile device, tablet, laptop, and wide screens.
- MUST ALWAYS use CSS over JavaScript for styling elements.
- MUST ALWAYS use `vw` units unless the element is a horizontal line or when creating a font-size that is relative to a sibling or parent element, in which case, `em` is fine.
- MUST ALWAYS use camelCase for React component props, local variables, and constant references. Keep snake_case for all fields stored in Yjs documents, and any string values such as discriminator fields (e.g. `"measurement_type"`).
- MUST ALWAYS use `fixedId` for creating deterministic IDs in test files instead of string literals or casting.
- MUST ALWAYS use `loadId` when loading existing IDs from stored data instead of using the `as` keyword to cast strings to branded ID types.
- MUST ALWAYS prefix a component's CSS classes with the component's full kebab-case name (`.label-table-row`, `.measurement-editor-root--open`, BEM `.label-editor__control`), never an abbreviation (`lt-`, `me-`, `le__`). The CSS file is named after the component, so the prefix is greppable from either side. Classes shared by several components keep a generic name (`.field-error`, `.tree-select`).
- MUST ALWAYS give every `<input>`, `<select>`, `<textarea>`, and third-party select (`inputId` on PrimeReact `TreeSelect` and `react-select`) an `id`. Ids must be unique on the page: a one-per-page field uses a fixed, prefixed id (`"recipe-editor-subtitle"`), a field repeated per row appends the row's id (`` `label-table-select-${label.id}` ``), and a reusable component builds its ids from `useId()` (`` `${uid}-duration` ``) so two instances never collide.
- MUST ALWAYS type datetimes as `"number.epoch"` in `arktype` schemas (integer milliseconds since the Unix epoch, as `Date.now()` returns), never plain `"number"`.

## Architecture

### Monorepo Structure (6 npm sub-projects)

```
recipe-book/
├── packages/
│   ├── shared/        # Yjs models, types, operations — shared by web & server
│   ├── web/           # Vite + React Router (Framework mode) SPA
│   │   ├── react-router.config.ts   # appDirectory: "src", ssr: false
│   │   ├── e2e/                     # E2E tests + PlayWright
│   │   └── public/
│   │       └── kitchenware.csv      # Static asset: default kitchenware (served by Vite)
│   │   └── src/
│   │       ├── entry.client.tsx  # Client bootstrap (HydratedRouter)
│   │       ├── root.tsx          # Root layout (HTML shell) + user gate + nav shell
│   │       ├── routes.ts         # Route definitions (React Router Framework mode)
│   │       └── routes/           # Route components
│   │           ├── index.tsx                              # / → redirect to /dashboard
│   │           ├── dashboard.tsx                          # /dashboard (history; see Dashboard)
│   │           ├── ingredients.tsx                        # /ingredients
│   │           ├── recipes.tsx                            # /recipes (list + inline new)
│   │           ├── recipes.new.tsx                        # /recipes/new (RecipeCreatorPage)
│   │           ├── recipes.new.blank.tsx                  # /recipes/new/blank (empty editor)
│   │           ├── recipes.$recipe_id.tsx                 # /recipes/:recipe_id
│   │           ├── recipes.$recipe_id.v.$version_id.tsx   # /recipes/:recipe_id/v/:version_id
│   │           ├── sessions.$session_id.tsx               # /sessions/:session_id
│           ├── settings.tsx                           # /settings (book settings)
│   │           ├── servers.tsx                            # /servers (linked servers; see Servers menu and page)
│   │           └── profile.tsx                            # /profile (user name, short password)
│   ├── ai/            # AI runner (Ollama), the organize / interpret prompts, a fake runner for tests
│   ├── ai-worker/     # Program that runs next to an Ollama and pulls AI requests from a server's queue
│   ├── server/        # Node.js sync server (Yjs document store per user) + Ollama AI endpoints
│   └── admin/         # Admin database (Postgres/PGlite): server users, grants, groups, licenses, AI jobs
│       └── migrations/              # NNNN_name.sql, run in order on server start
├── netlify.toml       # The app's Netlify site (netlify/console/ is the admin console's)
├── AGENTS.md
└── PROJECT_SUMMARY.md
```

### Routing (React Router v7 — Framework Mode)

The app uses **React Router v7 in Framework mode** via `@react-router/dev/vite` Vite plugin.

- **`root.tsx`** — exports `Layout` (HTML shell) and the default `Root` component (auth gate + nav). Authenticated users see the nav bar + `<Outlet>` with outlet context `{ userName, onRename }`.
- **`routes.ts`** — explicit route definitions using `index()`/`route()` helpers.
- **Route components** — thin wrappers that read `useOutletContext<RootContext>()` for `userName`/`onRename`, then delegate to page components.
- **`RecipeEditorPage`** at `/recipes` — still uses internal state for list↔editor transitions. `RecipeEditor` is exported for direct use by `/recipes/:id` and `/recipes/:id/v/:vid` routes.
- **NavMenu** — uses `<Link>` components (no `onNavigate` callback); closes on blur via `onBlur`+`focusout`.
- **UserMenu** — closes on blur via same pattern.

### State & Sync

- **One document per book:** a recipe book is a single `Y.Doc` holding every root map (`book_meta`, `ingredients`, `containers`, `labels`, `recipe_labels`, `recipes`, `recipe_folders`, `sessions`, `session_item_states`, `book_settings`). `useBookDoc(bookId)` (`hooks/useYjsDoc.ts`) creates it and provides it through `BookDocContext` (`contexts/docContext.ts`); every `use*Store` hook reads it with `useBookDoc()` from that context. See `docs/single-document-book-plan.md` for the roadmap (migration, `book_meta`, device book registry, undo, export/import).
- **Local persistence:** `y-indexeddb` (browser IndexedDB), one database named `book-<book_id>`. Data written by earlier builds under `kitchenware-<book_id>` and `recipes-<book_id>` is merged into the book document on open (`storage/legacyBookMigration.ts`, idempotent, written with `MIGRATION_ORIGIN` so it is never undoable) before `whenSynced` resolves; the old databases are left in place until a later release removes them
- **Cross-browser sync:** Optional Node.js server. A book syncs with each of the user's linked servers that it is on (see Book Sync)
- **Server:** Single `/sync` endpoint exchanges Yjs updates for a user's document and sends back updates to the default kitchenware list
- **Conflict resolution:** On kitchenware conflicts, user is prompted to accept incoming, keep local, or rename local and accept incoming

### Server AI

The sync server runs a local language model through Ollama; the runner and the prompts live in `packages/ai` (`@recipe-book/ai`, used by the server and by the AI worker) and the job tracing in `packages/server/src/ai/`. `docs/server-ai.md` covers setup and the environment variables, `docs/ai-worker.md` the worker.

- **AI worker** (`packages/ai-worker`, `docs/ai-worker.md`, `docs/serverless-plan.md` PR 10): `createWorker({ api, runners, maxConcurrency, heartbeatMs, claimWaitMs })` heartbeats, long-polls `POST /ai/worker/claim`, runs each claim with `runClaimedRequest` (the same `organizeIngredients` / `interpretRecipe` the server ran, through a `recordingRunner` that notes every prompt as a `WorkerStep`) and posts `POST /ai/worker/requests/:id/answer` (or `/release` on shutdown). `createWorkerServerApi` is its fetch client (`WorkerApiError`: `unauthorized` ends the program, `unavailable` is retried with a growing pause); `parseWorkerConfig` reads its environment. The server side is `routes/aiWorker.ts` (mounted at `/ai/worker`, authenticated by `authenticateAiWorker`, not a user token) over `claimAiRequest`, `renewAiRequests`, `completeAiRequest` and `releaseAiRequest` (`admin/src/workers/aiRequests.ts`); the wire shapes are `shared/src/ai/aiWorker.ts`. A claim is one `UPDATE … FOR UPDATE SKIP LOCKED` under a lock on the worker (so it never runs past `max_concurrency`) and only takes a queued request for a model the worker serves, of a running job, preferring no other worker. Heartbeats renew leases and name what to stop (a paused job's request goes back to `queued`, a stopped job's fails as `stopped`). The first answer wins; a late one is dropped with its steps. `routes/__tests__/aiWorkerEndToEnd.test.ts` runs a real worker against `TestServer.fetch`.
- **Waking** (serverless PR 15, `docs/ai-worker.md`): a worker with `ai_workers.can_wake` has a
  **wake relay** (`ai-worker/src/wakeRelay.ts`, run by `relayMain.ts` on an always-on machine) at its
  nudge address. The relay passes a signed nudge on; when nothing answers it replies
  `AsleepNudgeResponse`, and wakes the machine through UpSnap (`upsnap.ts`) only when the nudge also
  carries `x-chefe-wake` (`signWake`). A separate header, so a worker that knows nothing of waking
  still takes nudges. **Order** (`ai_workers.priority`, 1 first, migration 0007): `reachWorkers`
  (`server/src/ai/nudgeWorkers.ts`) nudges the workers in order, one at a time, stopping at the first
  that is up with room (`running < max_concurrency`, by live leases). When none is, it wakes one
  sleeping machine: the one already waking, else the first whose wake has not run out on this work
  (`wakeGaveUp`), so a later one waits out an earlier one's whole timeout. Asking whether AI is
  available wakes only the first in order. `GET /ai/requests/:id` names the `waking` worker, which
  `ImportAiProgress` shows. `pickPreferredWorker` (workers that poll) picks one with room, then by
  order. A waking worker (`waking_since` within
  `wake_timeout_seconds`) keeps requests queued (no 503, and `sweepAiQueue` leaves them), and a
  server that could wake one says AI is available. Migration 0006. Tests: `routes/__tests__/aiQueue.test.ts`
  ("a worker whose machine sleeps").
- **The client waits for queued AI.** `UserServerApi.organizeIngredients` / `interpretInstructions` (`shared/src/account/serverApi.ts`, `aiStep`) take a synchronous answer as it is, and on a 202 `EnqueuedAiRequest` poll `GET /ai/requests/:id` every `aiPollMs` (`AI_POLL_MS`, 1 s) until `done` or `failed` (a failure carries the server's `reason` and words, as the synchronous call does; three dropped connections in a row, or an abort, end the wait). They take an optional `onState` (`AiRequestStateListener`: `queued` | `running`); `ServerAi` passes it on and `ImportAiProgress` shows "Waiting for an AI worker on <server>…" while queued. Fake servers in web tests implement `UserServerApi` directly, so they answer synchronously; the polling is tested in `shared/src/account/__tests__/serverApi.test.ts`, `web/src/server/__tests__/serverAiClient.test.ts` and, against the real routes and a real worker, `server/src/routes/__tests__/aiQueue.test.ts`.
- **Queued AI** (`AI_ENGINE=workers`, `docs/serverless-plan.md` PR 11, `docs/ai-worker.md`): `AiEngine` is `none | ollama | workers`. With `workers`, `createApp` builds `createQueueRunner` (`ai/queueRunner.ts`: `status()` says whether a worker that is up serves `OLLAMA_MODEL`; it runs nothing) and `createAiRoutes` is given `queued: true`, so `POST /ai/organize-ingredients` and `/interpret-instructions` need a `job_id` and answer 202 `EnqueuedAiRequest` (`shared/src/ai/aiRequests.ts`) after checking the job is running (`stateRefusal`), its license (`stepRefusal`) and that a worker is up for the model (`pickPreferredWorker`, else 503), and `GET /ai/requests/:id` answers `AiRequestStatus` (the `answer` is what the synchronous call would return; a queued request of a since-paused or stopped job is failed `paused` / `stopped` when polled). With `ollama` the steps still run the model and wait. **The nudge** (serverless PR 14): a worker with `ai_workers.nudge_url` (set in the console, never by the worker) sends nothing while idle. `nudgeWorkers` (`ai/nudgeWorkers.ts`) POSTs `x-chefe-nudge` (`signNudge` in `shared/src/ai/aiNudge.ts`, keyed with SHA-256 of the worker secret, which is `secret_hash`; 4 s timeout, no redirects) to `listNudgeTargets(model)`: on enqueue (503 when none answers and no other worker is up), from `createQueueRunner`'s `status()` for silent ones, and on `GET /ai/requests/:id` for a queued or lapsed request at most every `RENUDGE_MS` (10 s, `takeNudgeTurn` over `ai_requests.nudged_at`), which then runs `sweepAiQueue`. The worker's answer is a `HeartbeatRequest` and counts as a heartbeat; a failed nudge sets `unreachable_since` and marks a silent worker down. `HeartbeatResponse.nudged` tells the worker it may go quiet (`createWorker({ nudgeable })`, `worker.nudge()`, `nudgeListener.ts`, `WORKER_NUDGE_PORT`). The console shows a quiet worker as idle or unreachable, and `GET /workers` marks stale ones down. Migration 0005. Tests: `routes/__tests__/aiQueue.test.ts` ("workers the server nudges"), `ai-worker/src/__tests__/`. **Stealing is in the claim query** (`claimAiRequest`): a queued request whose preferred worker is down, disabled or silent for `WORKER_STALE_MS` (30 s) may be claimed by any worker serving the model, and so may a running one whose lease ran out, up to `MAX_REQUEST_ATTEMPTS` (3); the claim route re-checks the license (`failAiRequest` on a refusal). `sweepAiQueue` (admin; every 15 s in `startServer`, inside `runSweep`, and on a poll of a stuck request) marks silent workers down and fails requests that ran out of attempts or waited `QUEUE_TIMEOUT_MS` with no worker up for the model. A failed request's words are `ai_requests.error_message` (migration 0004). Tests: `routes/__tests__/aiQueue.test.ts` (a real worker against the routes), `workers/__tests__/aiWorkers.test.ts` ("stealing and upkeep", both adapters).

- `AiRunner` (`packages/ai/src/aiRunner.ts`) is the seam: `model`, `status()` and `loadedModels()` (neither rejects; Ollama's `/api/ps`) and `generateObject({ system, prompt, schema, maxTokens?, signal?, trace? })`, where `schema` is a `Companion` that is sent to the model as the answer format and checked on the way back. `trace` is told about every answer (`AiTrace`: the raw answer, `total_ms`, `load_ms`, prompt and answer tokens; a retry gives a second). It rejects with an `AiRunnerError` whose `reason` is an `AiFailureReason`: `unavailable | timeout | invalid_output` from the model, `paused | stopped` from an admin, `unlicensed | over_limit` from the license. Schemas for model answers use plain strings (not branded ids) so they convert to JSON Schema; endpoints check ids themselves.
- `createAiRunner(config)` picks `createOllamaRunner` or `createDisabledRunner` (`AI_ENGINE=none`). The Ollama runner caps concurrency, times out, and asks once more after a malformed answer.
- `createAiRouter(runner, jobs?)` (`routes/ai.ts`) serves `GET /ai/status` and the two steps. Failures answer by reason (`FAILURE_STATUS`: 503 for the model, 409 `paused`/`stopped`, 403 `unlicensed`, 429 `over_limit`). Tests use `@recipe-book/ai/testing` (`fakeRunner(reply)`, traced like Ollama).
- **AI jobs** (with an admin database, which `createApp` always passes): `POST /ai/jobs` (`StartAiJobRequest` in `shared/src/ai/aiJobs.ts`: `kind`, `book_id`, `book_name?`, `group_id?`) starts a job for the logged-in book user under a running license (`admitAiJob` in `admin/src/jobs/admitAiJob.ts`: their server user's groups, the first with a limit left), answering `{ job_id, group_name, license_name }`; `POST /ai/jobs/:id/finish { failed? }` ends it. A step names its `job_id` and runs through `tracedRunner` (`ai/aiJobs.ts`), which refuses it unless the job is `running` and its license has tokens left (`stepRefusal`), records it (`ai_job_steps`: system prompt, prompt, model, answer or `error_reason`, timings, tokens, which add up on the job), and registers an `AbortController` with `AiJobRegistry` so an admin's Stop aborts it in flight. Pause and stop are stored in the database (`applyAiJobEvent`), so every instance follows at the next step. A job is admitted and created in one transaction that holds an advisory lock on each group `admitAiJob` looks at, so jobs started at once cannot both take a group's last job or slot. The token limit is soft: it is checked before each step and counted after, so steps already running finish (a failed step counts what the model reported using). With `AI_REQUIRE_LICENSE` (the default) a step without a job, or a job without a license, gets 403 `unlicensed`; without it, steps run untraced and jobs may start unlicensed. Every hour `index.ts` runs `sweepAiJobs`: a job untouched for `AI_JOB_IDLE_MS` (10 minutes) is marked done, and prompts and answers older than `AI_JOB_RETENTION_DAYS` (30) are cleared (what they used is kept).
- `middleware/cors.ts` (a Hono middleware) allows only the `CORS_ORIGINS` web origins. It is not authentication (see Server Authentication).
- The request and response shapes both sides validate live in `packages/shared/src/ai/`.
- **The web app runs AI on one of the user's linked servers**, through that server's `UserServerApi` (its session cookies, `X-Chefe-User`, one refresh on 401; `aiStatus`, `startAiJob`, `finishAiJob`, `organizeIngredients`, `interpretInstructions`, each taking an `AbortSignal`). `serverAi(api)` (`server/serverAiClient.ts`) wraps it as a `ServerAi` whose calls never reject: each returns a `ServerResult` whose failure carries the server's `AiFailureReason` (or `logged_out` for a 401, `invalid_output` for an answer it cannot read). `useAiServers()` gives the linked servers and `aiFor(server)` (none outside a signed-in shell; `LinkedServersStore.apiFor` underneath). `useServerAiStatus(aiServers)` gives one `AiServerChoice` per server (`checking | ready | unusable` with the reason, which the import dialog shows after the server's name, so `besideServerName` turns this app's own "<server> could not be reached: …" or "<server> answered 502." into "It …" and logs the detail): `/ai/status` (which says `jobs` and `license_required`) and, when a license is required, the server user's licenses; `recheck` asks again and is absent with no linked server. `VITE_SERVER_URL` is now only the default address in the link form.
- **AI requests go to one linked server** (every server is still synced with). The choice is
  device-local, per user (`storage/aiServerChoice.ts`, `chefe_ai_server_<user_id>`,
  `{ server: ServerUrl | null }`): before any choice, or once the chosen server is unlinked, it is
  the first linked one; `null` means none was wanted. It is set by "Use this server for AI" (ticked
  by default) when linking, and by "Use for AI" in the Servers menu. `useLinkedServers` gives it as
  `aiServer` / `setAiServer`, and `useAiServers()` as `active`. `useServerAiStatus(aiServers)` asks
  only that server, giving its `AiServerChoice` (`checking | ready | unusable`, or `null` with no AI
  server), and asks again when the server changes or comes back (`reconnections`) and on `recheck`.
- **The import dialog** stops at its options whenever the user links a server, saying which server
  would run the AI, or why it cannot ("Check again" asks again). "Use server AI" stays pressable for
  a server that cannot run it, and pressing it opens the Servers menu with the reason (so does any
  failure during a run; a pause is not one): `reportFailure` on `useAiServers`, which is
  `reportAiFailure` on the store. `ImportAiProgress` starts one job per kind of work on a server with
  `jobs` (for the book's id and name), names it on every step, and finishes it when that work is done
  or the dialog moves on (failed after an error). A `paused` answer shows "Paused on <server>" and
  asks again every `PAUSED_RETRY_MS` (15 s); `stopped`, `unlicensed` and `over_limit` end the run
  (Retry disabled; Skip and Back still work). Choosing another server in the menu during the run
  carries on there (the failed server's job is finished as failed), keeping the answers so far.
  Tests mock `hooks/useAiServers.ts` (`ImportModalAi.test.tsx`), or use `fakeUserServer`'s `ai`
  (`server/__tests__/fakeServerAi.ts`: `settings`, `pause`/`resume`/`stop`, `grantLicense` on the
  fake server).
- **A single failure never stops a run.** The organize and interpret prompts skip what times out or answers unusably (`isSkippable` in `ai/skippable.ts`; a failed batch of ingredients is asked again one by one) and return its ids as `skipped`; `unavailable` still fails the request. `maxTokens` caps every answer (`num_predict`) so a repeating model is cut off long before `AI_TIMEOUT_MS`, thinking is off, and the one retry samples differently. The default model is `gemma4`; the measurements are in `docs/server-ai.md`.
- **The AI only suggests.** The model runs ahead of planning, its answers are plain data, and a pure function applies the accepted ones to a copy of the export before `planImport` sees it. A slow or failed model can never leave a half-written import.

### Recipes from Web Pages (`packages/shared/src/ingest/web/`)

**The web app reads pages itself; no sync server, login or license is needed.** `readWebRecipe(url,
linked, signal)` (`web/src/server/webRecipeReader.ts`) asks JustTheRecipe and answers with a
`RecipeCandidate`, the one standard shape every source is turned into.

- `RecipeExtractor` (`recipeExtractor.ts`) is the seam: `extract(url, signal)`, rejecting with a
  `RecipeExtractorError` (`no_recipe | unavailable | timeout | invalid_output`).
  `createJustTheRecipeExtractor({ endpoint?, … })` (`justTheRecipeExtractor.ts`), shared by the web
  app and the server, asks JustTheRecipe's `extractRecipeAtUrl`, which reads the page and answers
  with JSON (not HTML). It is sent the page's address, and no cookies or referrer. Its API is
  undocumented, so its answer is checked with `JustTheRecipeResponse`.
- **Through the app's own host.** JustTheRecipe allows no other origin (no CORS headers), so a
  browser cannot call it directly. The app asks `/just-the-recipe` (`JUST_THE_RECIPE_PATH`), and
  whatever serves the app forwards that one path: `public/_redirects` on Netlify (ahead of the rule
  that answers everything else), the `proxy` in `vite.config.ts` for `dev` and `preview`. Another
  host needs the same rule.
- **A linked server is the fallback.** When the host does not forward (or JustTheRecipe cannot be
  reached or understood from here), the first linked server that is not logged out is asked through
  `UserServerApi.extractRecipe`: `POST /recipes/extract` `{ url }` (`server/src/routes/recipes.ts`),
  which uses the same extractor. It needs a logged-in user, so the server is not an open relay. A
  bad address answers 400, a page with no recipe 422, the reading service failing 502 and taking too
  long 504. `no_recipe` and `timeout` are final, and no server is asked.
- **Reading never interprets.** Interpreting instructions, organizing ingredients and inferring
  containers are the import dialog's optional AI steps (`/ai`), the only part that needs a server,
  because they match against the book the user has open and show every suggestion for review.
- Web tests use `stubJustTheRecipe()` (`server/__tests__/fakeJustTheRecipe.ts`); the server's use
  `testing/fakeRecipeExtractor.ts`. `e2e/WebRecipe.spec.ts` answers `/just-the-recipe` itself, and
  its fallback runs against `testing/e2eServer.ts`, so neither reads a real page.

### Server Admin (`packages/admin/`)

Being built as a stack of PRs (`docs/server-admin-plan.md`, which has the full design, data model
and permission table). **Terms:** the accounts people create on a device (`UserId`, now also named
`BookUserId`) are **book users**; a **server user** is a per-server account in the admin database
that book users link to (at most one per book user, many book users per server user) for grants,
groups and, through groups, licenses. An "admin" is a server user with grants, plus the bootstrap
admin the first-run wizard creates. Wire paths and storage keys (`/users`, `user-<id>`) keep their
names.

- **Database:** `Db` (`db/db.ts`: `query` with `$1` parameters, `exec` for scripts, `transaction`,
  `close`) has two adapters: `createPgDb` (`pg`, Postgres 15 or later) and `createPgliteDb` (PGlite,
  in a folder or in memory). `openDb(DATABASE_URL)` picks one: `postgres://…`, `pglite://<folder>`
  (the default, `pglite://./data/admin-db`, so `npm run server` needs no database installed) or
  `memory://`. `bigint` columns (epoch milliseconds, counts) read as numbers on both. Rows are
  `unknown` until checked with `readRows` / `readRow` (`db/rows.ts`) against a `Companion`.
- **Migrations:** `migrate(db)` runs every `migrations/NNNN_name.sql` not yet in `schema_migrations`,
  in one transaction under an advisory lock (so several instances can start at once), and refuses a
  database with a migration this build does not know. A change to the schema is a new file, never an
  edit to one that has shipped. Because of the one transaction, a migration cannot use what Postgres
  refuses inside one (`CREATE INDEX CONCURRENTLY`, `VACUUM`); the first that needs it must change
  `migrate` first. The sync server opens and migrates the database on start (`openAdminDb` in
  `server/src/admin/`), and exits with one line saying why when it cannot.
- **Server users** (`serverUsers/serverUserRepository.ts`, `ServerUserId`/`GroupId`/`GrantId` in
  `types/ids.ts`): functions over a `Queryable`, so they compose inside one transaction —
  `insertServerUser`, `getServerUser`, `findServerUserByUsername`, `getBootstrapAdmin`, `listGrants`,
  `addGrant` (giving a held grant changes nothing), `removeGrant`, `groupIdsOf`, `useTotpStep`,
  `endAdminSessions`. Rows keep the database's `null`s. `insertServerUser` rejects a taken
  username; a page that looked the name up first turns that rejection (`isUsernameTaken`) into the
  answer its lookup would have given, since another admin can make the name in between.
  `insertServerUserIfFree` answers `undefined` instead (`ON CONFLICT DO NOTHING`), which leaves a
  transaction usable for another try.
- **Grants and permissions** (`permissions/`): `AdminRole` (`monitor < maintainer < manager <
owner`), `GrantScope` (`global | group | server_user`) and `Grant`, written `role/*`,
  `role/group:<id>`, `role/server_user:<id>` (`parseGrant` / `formatGrant`). `roleOn(grants,
target)` is the highest role among the grants that reach a `PermissionTarget` (a group reaches its
  members, their book users and the jobs it is billed for; an unlinked book user only `*` reaches),
  so overlapping grants union to their widest scope. `can(grants, action, target)` checks the one
  table `ACTION_ROLES`. `canGrant` needs owner (through `*` or a group, never `server_user:`) over
  both the grantee and the grant's scope, so a new admin's allowance never exceeds the granter's;
  `canChangeServerUser` / `canRemoveServerUser` also need owner over every scope a target's owner
  grants reach, and always refuse the bootstrap admin.
- **Credentials** (`crypto/`): admin passwords are argon2id PHC strings (12–128 characters,
  `hashPassword` / `verifyPassword`). TOTP is RFC 6238 (`matchTotp` accepts a step either side and
  returns it; `useTotpStep` makes each code work once). TOTP secrets are sealed with `SecretBox`
  (AES-256-GCM), whose key lives in the sync server's `server_keys` store (`loadSecretBox`, which
  refuses to replace a key it cannot read, and makes the key with `saveIfAbsent`, so instances
  starting together on a new server share one), never in the database.
- **Bootstrap admin** (`bootstrap/`): `createBootstrapAdmin` makes the one server user with
  `is_bootstrap` and `owner/*` (refused when one exists; the console can never change it). It runs
  under an advisory lock, and a unique violation from a writer that slipped past its checks becomes
  the same `BootstrapError` (`reason: "exists"` for another bootstrap admin, which
  `ensureBootstrapAdmin` treats as the console being open; `isUniqueViolation` in `db/errors.ts`);
  `resetBootstrapAdmin` replaces its password and TOTP and ends its sessions. Both write the audit
  log (`audit/auditLog.ts`, `recordAudit` inside the same transaction). `runBootstrapWizard` /
  `runBootstrapResetWizard` ask through a `Prompter` (`terminalPrompter` hides passwords and keeps
  piped lines; tests use `testing/scriptedPrompter.ts`) and show the `otpauth://` link as a terminal
  QR code. On start the server calls `ensureBootstrapAdmin`: at a terminal it runs the wizard;
  without one the console stays closed and the log says to run `npm run admin:setup` (and
  `npm run admin:reset-bootstrap` to reset), both in `packages/server/src/scripts/`.
- **Console app** (`web/createAdminApp.ts`, `createAdminApp({ db, box, publicUrl })`, a web-standard
  Hono app: `app.fetch(request)`): the server serves it with `@hono/node-server` on `ADMIN_PORT`
  (3002) once there is a bootstrap admin, and `functions/admin.ts`-style wrappers can serve it as a
  Netlify function (see "Admin console function"). `ADMIN_PUBLIC_URL` is its origin
  and names it in authenticator apps (`adminIssuer`). Server-rendered pages and plain forms, no
  script; a strict CSP, `Referrer-Policy: same-origin` (not `no-referrer`, under which browsers
  post forms with `Origin: null`) and `no-store`.
  - **Markup** is built with the `html` tagged template (`web/html.ts`), which escapes every value
    that is not already `SafeHtml`; `raw()` only for markup the server drew (the QR SVG). Prettier
    formats `html` templates, so whitespace inside them is not significant. `layout.ts` wraps a
    page in the header and nav; `admin.css` (served at `/assets/admin.css`) is the web app's e-ink
    look, kept in step by hand.
  - **Sessions** (`web/sessions.ts`): a random token in the `chefe_admin` cookie (`HttpOnly`,
    `Secure`, `SameSite=Strict`, 12 hours), stored as its SHA-256 in `admin_sessions` with the
    session's CSRF token. `createRequireAdmin` lets a request through only for a live session of a
    server user who is not disabled, has a password and TOTP, and holds a grant; `adminOf(req)` gives
    the `AdminContext` (user, grants, memberships, `groupsOf`, `csrf`). A cookie that is not valid
    percent-encoding counts as none. Every logged-in change goes through `allowChange`: `Origin`
    must be `ADMIN_PUBLIC_URL`'s, and the form must carry `_csrf`. Login and setup links have no
    session yet, so they use `allowChangeBeforeLogin`, the origin check alone (a form posted from
    another site carries that site's `Origin`, and none is refused).
  - **Login** (`pages/loginPages.ts`): username, password and a TOTP code, each code once
    (`useTotpStep`); every failure gives the same answer, and an `AttemptLimiter` (`console-login-username`,
    `console-login-address`, from `AdminAppDependencies.limiter`, memory by default) locks a username after
    5 failures and an address after 20, for 15 minutes (in memory, per instance, until a shared one is injected). The address is
    the one `X-Forwarded-For` gives through the proxies `ADMIN_TRUST_PROXY` lists (`loopback` by
    default; `TrustProxy` in `web/trustProxy.ts` checks it), so behind a proxy it does not list
    every admin shares one address. `/setup/:token`
    (`serverUsers/setupTokens.ts`: hashed, one use, 7 days) sets a password and enrolls TOTP; the
    secret travels in the form sealed by the `SecretBox`. Never for the bootstrap admin.
  - **Admins** (`pages/adminPages.ts`): `/` (your roles), `/admins` (server users holding a grant
    that the actor may `view_grants` on, their groups and grants; "✕" on each grant `canGrant`
    allows; a setup link for each admin `canManageAdmin` allows), "Give a role" (owners: an unknown
    username becomes a new server user in the grant's group, with a setup link shown once), and
    `/audit` (any role over `*`). Taking someone's last grant ends their sessions. Every change is
    audited in its own transaction.
- **Book users and links** (`bookUsers/`): the sync server tells the admin database about each
  book user it sees (join, login, account sync) through `AdminHooks.bookUserSeen`
  (`createAdminHooks(db)`, which logs and swallows a failure), into `book_users`
  (`recordBookUserSeen`, `getBookUser`, `listBookUsers` with text/group/server user filters,
  `deleteBookUser`). `linkBookUser` / `unlinkBookUser` keep `server_user_links` (at most one server
  user per book user). Link codes (`linkCodes.ts`): 10 characters of Crockford base 32, hashed,
  one use, 15 minutes (`createLinkCode`, `normalizeLinkCode` reads O/I/L as digits;
  `redeemLinkCode` answers `redeemed`, `expired` (a real code past its time, which is not counted as
  a wrong guess) or `unknown`). `BookUserDirectory` is how the console reads what only the sync
  server holds (account, books, waiting devices, the books a removal would delete) and removes a
  book user, answering with the books it actually deleted (an owner added after the confirm page
  keeps a book), which is what the audit records; the server implements it
  (`server/src/admin/bookUserDirectory.ts`), and tests use `testing/fakeDirectory.ts`.
- **Groups** (`serverUsers/groups.ts`): `createGroup` (unique name, `GroupName` up to 64),
  `listGroups` with member counts, `groupMembers`, `addGroupMember`, `removeGroupMember`.
  `canAddGroupMember` needs manager on the group and on the member, unless the member is a newcomer
  (no group, no role); making groups is `create_groups` (manager on `*`).
- **Directory pages**: `/book-users` and `/book-users/:id` (account, devices, books on this server,
  waiting devices with Decline, link to an existing or new server user, unlink, and removal behind a
  confirm box that names the books only they own); `/server-users` and `/server-users/:id` (linked
  book users, groups with add and "✕", roles for managers, "Make a link code", removal); `/groups`
  and `/groups/:id` (members, add by username or by a verified email or phone, "✕", new group,
  and licenses: give one with an optional end date, "✕" ends a running one). `/book-users` filters
  "Licensed only" and tags licensed rows; `/server-users/:id` has a "Server AI" section (running
  licenses, latest requests, contacts for `view_contacts`). Every list shows only what the admin's
  grants reach (`view_identity`), and a page out of reach answers 404. Shared helpers are in
  `web/pages/common.ts` (`granteeOf`, and `loadGrantee`, which reads the grants too).
- **Licenses** (`licenses/`): `licenseKinds.ts` (`UNLIMITED_LICENSE_KIND` is seeded; a `null` limit
  is no limit; a retired kind can no longer be asked for or given), `groupLicenses.ts`
  (`assignLicense`, `endLicense`, `groupLicenses`, `activeLicensesOf` a server user,
  `licensedBookUsers` for badges; a license runs from `starts_at` until `ends_at`, if any) and
  `licenseRequests.ts` (one pending request per server user; `approveLicenseRequest` starts the
  license in a `LicenseDestination`: `personal`, a group named after the server user, or a group
  they are in). Pages (`web/pages/licensePages.ts`): `/license-kinds` (edit with
  `edit_license_kinds`) and `/license-requests` (approve with `approve_license_request` on the
  server user, plus `create_groups` for a personal group or `assign_license` on the chosen group;
  decline). The wire types are in `shared/src/licenses/licenseWire.ts`.
- **Contacts** (`contacts/`): a server user's email addresses (lower-cased) and phone numbers
  (E.164), checked by `normalizeContact`. `startContactVerification` gives a 6-digit code (hashed,
  10 minutes, 5 tries; a verified contact gets none) and `verifyContact` checks it.
  `ContactDelivery` sends codes; `createConsoleDelivery` prints them to the log and, with
  `CONTACT_OUTBOX_FILE`, appends them as JSON lines (`CONTACT_DELIVERY=console` is the only choice).
- **AI jobs** (`jobs/`): `aiJobs.ts` (`createAiJob`, `getAiJob` and `listAiJobs` with the names
  joined in, `AI_JOB_TRANSITIONS`, the job lifecycle as a state machine: each `AiJobEvent` (`pause`, `resume`, `stop`, `finish`, `fail`) with the states it can happen in and the one it leads to (running ⇄ paused, then `stopped | done | failed` for good); `nextAiJobState` reads it, and `applyAiJobEvent` applies an event with one conditional `UPDATE`, so racing instances agree; the console's buttons and `sweepAiJobs` use the same table,
  `startAiJobStep` / `finishAiJobStep`, `aiJobSteps`, `deleteAiJobResults` (clears the text,
  keeps the counts, and a step finishing later stores none), `groupAiUsage` (jobs and tokens since
  `monthStart` in UTC, active jobs) and `sweepAiJobs`). `admitAiJob` and `stepRefusal` apply a
  license kind's limits. `AiJobControl` (`stop`, `loadedModels`, `model`) is how the console
  reaches the sync server's AI; the server's `AiJobRegistry` implements it and `createAdminApp`
  takes it as `jobControl`. Pages (`web/pages/jobPages.ts`): `/jobs` (filters by state, kind,
  group, `?server_user=`; the engine's loaded models) and `/jobs/:id` (facts, steps with
  collapsible system prompt, prompt and answer for `view_details`; Pause, Resume and Stop for
  `control_job`; "Delete results" behind a confirm box for `delete_job_results`). A job is
  reached through its group and its server user (`PermissionTarget` `job`), so a job with
  neither only `*` reaches. Every change is audited (`ai_job_paused`, `ai_job_resumed`,
  `ai_job_stopped`, `ai_job_results_deleted`).
- **AI queue data model** (`workers/`, `migrations/0003_ai_queue.sql`, `docs/serverless-plan.md` PR 9;
  the worker and the claim are PRs 10 and 11, the web side PR 12; see Server AI for how requests are
  queued and stolen):
  - `ai_workers` (`aiWorkers.ts`, `AiWorker`): `name` (unique), `models`, `max_concurrency`,
    `nudge_url`, `unreachable_since` (see The nudge under Server AI),
    `status` (`up | down`, down until the first heartbeat), `loaded_models`, `last_heartbeat_at`,
    `disabled_at`. The secret is `aiw_` + 256 random bits, shown once by `createAiWorker` /
    `rotateAiWorkerSecret`; only its SHA-256 is kept (`authenticateAiWorker` finds a worker by it and
    refuses a disabled one as if it were unknown). `recordWorkerHeartbeat` sets it up (not for a
    disabled one), `markStaleWorkersDown(staleBefore)` is what `sweepAiQueue` calls, and
    disabling marks a worker down at once so its work can be taken over.
  - `ai_requests` (`aiRequests.ts`, `AiRequest`): one model request of a job (`job_id`, `kind`,
    `payload`, `model`, `preferred_worker_id`, `queued | running | done | failed`, `claimed_by`,
    `lease_expires_at`, `attempts`, `answer`, `error_reason` an `AiFailureReason`).
    `enqueueAiRequest`, `getAiRequest`, `listAiRequestsOfJob`, `queueDepth`. A request goes with its
    job, and survives its preferred worker being removed. Its payload and answer are job results:
    `deleteAiJobResults` and the sweep clear them with the steps' prompts. `ai_job_steps.request_id`
    names the request a step answered.
  - **Console pages** (`web/pages/workerPages.ts`): `/workers` (maintainer on `*`: names, status,
    models, loaded models, last heartbeat), and for owners on `*` (`manage_workers`; a worker's
    secret reads every job's prompts and answers) `/workers/:id`: add, edit, disable or enable, and
    "Make a new secret" (the old one stops at once). Secrets appear on the page that makes them and
    nowhere else, and never in the audit log (`ai_worker_created`, `_changed`, `_disabled`,
    `_enabled`, `_secret_rotated`). There is no delete: disable a worker instead.
- **Console tests** use `testing/consoleKit.ts`: `consoleKit({ directory?, jobControl?, open? })` gives the app on a migrated memory
  database with a movable clock, `makeAdmin(username, grants, { bootstrap?, groups? })`, `code()`
  (the test secret's TOTP now) and `login(username)`, a session whose `post` adds the origin and CSRF
  token (`postTo(app, …)` posts to another app on the same database).
- **Tests:** `testing/testDb.ts` gives `pgliteTestDb()` (memory), `pgTestDb()` (the `pg` adapter
  against PGlite served over the Postgres wire protocol by `@electric-sql/pglite-socket`) and
  `migratedTestDb()` (and `migratedPgTestDb()`). Adapter tests, and repository and page tests whose
  SQL production runs through `pg`, run on both with `describe.each(MIGRATED_ADAPTERS)`.
  `testing/staleView.ts` wraps a database so chosen lookups (the first `times` of them) find
  nothing, as if another writer committed just after them: how the tests reach races. The PGlite
  socket server behind `pgTestDb` runs one connection at a time, so concurrent calls there never
  interleave; a test of a lock checks that it is taken first.

### Server Authentication (`packages/server/src/auth/`)

Being built as a stack of PRs (`docs/auth-plan.md`). The server side is in place: post-quantum access
tokens, users, passkeys, the OAuth 2 token endpoint, and book roles with access requests. `createApp(deps)` (`app.ts`) builds the whole server
from injected stores, key ring and clock; `startServer(options)` (`startServer.ts`) opens and migrates the admin database, runs the bootstrap wizard, loads the keys and listens, and `index.ts` only calls it with the real runner (`testing/e2eServer.ts` calls it with a fake model and a bootstrap admin made from `E2E_ADMIN_*` test credentials, for `e2e/ServerAdmin.spec.ts` and `e2e/WebRecipe.spec.ts`). Server tests drive it
through `testing/testServer.ts` (`createTestServer`, `testClient`, `join`, `login`, `redeem`) and
`testing/softAuthenticator.ts`, a software passkey (ES256, "none" attestation; `SoftKeychain` holds
several as a platform authenticator does, replacing by user handle and honoring
`excludeCredentials`) the WebAuthn library
verifies like a real one.

- **Users** (`auth/userRepository.ts`): each user's document in the `users` store; usernames reserved
  here and passkey counters in `auth_state` under `hashedKey(prefix, value)` (SHA-256, so dots and
  tokens never become keys). `applyUpdate` runs `checkUserDocUpdate` under the user's lock; username
  reservations take a second, shared lock (always after the user's). When the account's new username
  is taken here, the signed change is kept, the old reservation stays, and the server records a
  `SyncFailure` on the user (`SERVER_ORIGIN`). `reservedUsername` is the name this server answers to.
- **Joining** (`routes/auth.ts`): `POST /auth/register/options` (user document with a username and
  `link_server` for this `PUBLIC_URL`, plus a PKCE challenge) → `/register/verify` (the authenticator
  response; returns the verified `passkey`) → `/register/complete` (the update in which the device
  signed `add_passkey` for exactly that passkey; returns `{ code, user_doc }`). The server never signs
  account changes. An existing user must be logged in to add a passkey: without their session,
  `/register/options` answers 409 with `code: "user_exists"` (`ApiErrorCode` in `serverApi.ts`,
  `ApiResult.code`), which tells the app to log in instead. A username in the sent document that
  another user holds is answered as taken first, so the app never signs it in on the way.
- **One passkey per server** (`auth/passkeys.ts`). Every server shares the web app's relying party
  id, and an authenticator keeps one discoverable passkey per relying party and user handle, so the
  handle is SHA-256 of the server's `PUBLIC_URL` and the user id (`isUserHandle` also accepts the
  bytes of the id, which passkeys made before this carry), and the passkey is named
  `<username> @ <server>`. The account lists every server's passkeys, but `excludeCredentials` and
  `allowCredentials` hold only those this server has a record of (`registeredHere` in
  `routes/auth.ts`): an excluded passkey the authenticator holds stops it making one at all.
  Nothing in an assertion names the server it was made for.
- **Logging in:** `POST /auth/login/options` (optional `username`; an unknown one gets the same answer
  as none) → `/auth/login/verify` (assertion + PKCE challenge) → `{ code }`. The passkey must still be
  in the signed account, so removing it there revokes it here; the counter is kept per server.
- **Tokens** (`routes/oauth.ts`): `POST /oauth/token` with `authorization_code` (+ `code_verifier`,
  S256 only) or `refresh_token` (body or cookie). `delivery: "cookie"` (the web app) sets only cookies;
  `"body"` (default) returns `access_token`/`refresh_token`. Codes are single-use for 60 s
  (`AuthorizationCodes`); refresh tokens are opaque, stored as hashes, and replaced on every use under
  a per-token lock (`RefreshTokens`). `POST /oauth/logout` revokes and clears.
  `GET /.well-known/oauth-authorization-server` describes it (no redirect `authorization_endpoint`:
  the passkey endpoints issue the code).
- **Cookies** (`auth/cookies.ts`): the ~4.6 KB access token is split across `chefe_at.0`, `chefe_at.1`
  (3800 characters each); the refresh token is `chefe_rt` with `Path=/oauth`. All are `HttpOnly`,
  `Secure` (browsers accept it from http://localhost) and `SameSite=COOKIE_SAME_SITE`.
- **`createAuthenticate(options, required)`** (`middleware/requireUser.ts`): reads `Authorization:
Bearer` or the cookies, checks the token against the server's clock, and stores the user for
  `authOf(req)` / `optionalAuthOf(req)`. A cookie-authenticated change (not GET/HEAD/OPTIONS) must carry
  an `Origin` in `CORS_ORIGINS`, else 403 (CSRF). CORS now allows credentials and `Authorization`.
- **`/users`** (authenticated): `GET /users/me` and `POST /users/sync` (`{ update? }` → the server's
  whole copy; 400 with the reason when `checkUserDocUpdate` refuses). `/users/device-requests`
  (`auth/deviceRequests.ts`, `DeviceRequestStore` in `auth_state`): a new device posts a
  `DeviceRequest` signed by the key it asks to add; the user's devices `GET` the waiting ones (those
  whose device the account now has are dropped) and `DELETE /:device_id` declines one. At most 10
  per user (`MAX_DEVICE_REQUESTS`), kept a week (`DEVICE_REQUEST_TTL_MS`). The rules are shared
  (`liveDeviceRequests`, `checkNewDeviceRequest`, `addDeviceRequest` in
  `packages/shared/src/account/deviceRequest.ts`) so the web tests' fake server follows them too.
- **`/server-user`** (`routes/serverUser.ts`, mounted when `createApp` is given `adminDb`):
  `GET /` (the caller's server user or `null`, `ServerUserResponse` in
  `shared/src/account/serverUser.ts`), `POST /link-codes` (a linked book user makes a code another
  book user enters), `POST /link { code }` (five wrong codes, then 15 minutes' wait), `DELETE /link`.
  `GET /` carries `licensed` and the running `licenses` (`admin/serverUsers.ts`,
  `serverUserSummary`). Asking for a license (`routes/licenseRoutes.ts`): `GET /license-kinds`,
  `GET|POST /contacts` (a book user's first contact makes their server user, named after the
  username, `ensureServerUser` in `admin/src/bookUsers/`, under an advisory lock on the book user
  so contacts sent at once make one; at most five codes per 15 minutes), `POST /contacts/:id/verify`,
  `DELETE /contacts/:id`, `GET|POST /license-requests` (needs a verified contact) and
  `DELETE /license-requests/:id`. `GET /books/:id/access` members carry `licensed`. `UserServerApi`
  has a method for each, and the web tests' fake server follows the same rules
  (`server/__tests__/fakeServerUsers.ts`, codes are `FAKE_CONTACT_CODE`, `approveLicense` plays the
  admin).
  With `adminDb`, `createApp` also records book users (`auth.admin_hooks`) and returns the
  `directory` the console reads them through. Removing a book user (`directory.remove`) takes them
  off every book and takes back their waiting requests for a role (`BookService.removeUser`, each
  book under its lock; a book they alone own is deleted from this server, see `orphanedBooks`, and
  the ids deleted are returned), clears their device requests, and forgets their document, username and passkey
  counters (`UserRepository.remove`); `/sync` and the refresh grant then refuse their tokens. Tests
  use `createAdminTestServer()` (a migrated memory admin database, whose verification codes land in
  `outbox`).
- **Server flow tests** (`routes/__tests__/serverFlows.test.ts`) run the shared client flows
  (`linkServer`, `logIn`, `syncUserDoc`, `joinFromNewDevice`, `approveDeviceRequest`) against the
  real app through `testing/testTransport.ts`, which keeps cookies like a browser.
- **Books** (`books/`, `routes/sync.ts`, `routes/books.ts`): the authoritative `BookAccess` per book
  lives in the `book_access` store (`BookAccessRepository`: `book-<id>`, plus a per-user index
  `user-<id>` of the books naming the user as a member or requester, under its own per-user lock,
  so `GET /books` never scans; `booksOf` keeps the ones with a role, `booksNaming` all). `BookService` runs every sync
  and every access change under the book's lock and mirrors the list into the book document
  (`writeBookAccessMirror`, keyed by `PUBLIC_URL`, `SERVER_ORIGIN`). `POST /sync` requires a token and
  returns `{ update, role }`: the first user to sync a book here becomes its owner (books stored before
  access lists existed included); a non-member gets 403; `checkBookUpdate` refuses any client change
  to this server's own mirror (another server's mirror, brought by a device that syncs with both, passes) and any change at all from a viewer (compared by `Y.snapshot`, so deletions count).
  `/books`: `GET /` (my books with role and name), `GET /:id/owners` (any logged-in user),
  `GET /:id/access` (members), `POST /:id/requests` `{ role }` (one per user, the latest wins),
  `POST /:id/requests/:rid/approve` `{ role? }` and `PUT|DELETE /:id/members/:uid` (owners; a member may
  also leave), `DELETE /:id/requests/:rid` (an owner, or the requester). A book always keeps an owner.
- Challenges, pending joins and codes are `EphemeralStore`s from `Coordination` (see Coordination), which
  today live in memory, so a login must finish on the instance that started it. Joining `put`s a
  verified registration back rather than changing it in place, which restarts its `CEREMONY_TTL_MS`.

### Coordination (`packages/server/src/coordination/`)

The first step toward several server instances. State that must be shared sits behind interfaces, each
with an in-memory implementation that is today's behavior, and `createApp({ coordination? })` /
`createAuthServices(…, coordination)` inject one `Coordination` (default `createMemoryCoordination(now)`;
`startServer` also hands its `limiter` to the admin console). With `STORAGE_ENGINE=netlify-blobs` it
passes `createNetlifyCoordination(NETLIFY_PROJECT_ID)` (the Blob-backed one, below); otherwise memory.

- `KeyedLock` (`run(key, work)`, `MemoryKeyedLock`): serial per key, parallel across keys, a failure does
  not poison the key, distinct keys may be nested , a key is not
  re-entrant. `Coordination.locks(namespace)`: `users`, `device-requests`, `books`.
- `EphemeralStore<T>` (async `put`/`peek`/`take`, `MemoryEphemeralStore`): `take` is atomic and
  single-use; expired values read as absent. `Coordination.ephemeral(namespace, codec)`: `auth-codes`,
  `registrations`, `logins`. A `Codec<T>` (`encode` to a string, `decode` to the value or `undefined`,
  never throwing; `jsonCodec`) is what a shared store would write, so values must survive it: the codecs
  live beside the types (`AuthorizationCodeCodec` in `auth/oauth.ts`, `PendingRegistrationCodec`, whose
  `state` bytes are base64url, and `LoginChallengeCodec` in `auth/services.ts`). A namespace is bound to
  its first codec. Code must not change a value it got from `peek`: `put` it again.
- `AttemptLimiter` (async `blocked`/`fail`/`reset`, `MemoryAttemptLimiter`, `AttemptLimiterFactory`) lives
  in `packages/admin` (the server depends on admin, not the reverse). `Coordination.limiter(namespace,
options)`: `console-login-username`, `console-login-address`, `link-codes`, `contact-code-sends`.
- Repositories and services (`UserRepository`, `DeviceRequestStore`, `RefreshTokens`, `BookService`,
  `BookAccessRepository`, `AuthorizationCodes`) take their lock or store as an optional trailing
  constructor parameter defaulting to memory, so tests need not pass one; production wiring always does.
- Each interface has a contract suite run with `describe.each` over its implementations
  (`coordination/__tests__/keyedLockContract.test.ts`, `ephemeralStoreContract.test.ts`, and
  `admin/src/web/__tests__/attemptLimiterContract.test.ts`, whose blob-backed twin is
  `coordination/__tests__/attemptLimiterContract.test.ts`: keep the two in step): a shared
  implementation is added to the list and must pass it. `auth/__tests__/sharedCoordination.test.ts`
  runs two `createAuthServices` over one memory `Coordination`, and over one Blobs service with a
  `Coordination` each.
- **Blob-backed coordination** (`coordination/blobs/`, `createBlobCoordination(store, { now?, lock? })`),
  for instances or functions that share Netlify Blobs (`docs/serverless-plan.md` PR 3):
  - `VersionedStore` (`versionedStore.ts`): `load` (value and version), `saveIfAbsent`,
    `saveIfVersion` (each answers the new version, or `undefined` for a lost race) and `save`.
    `createBlobsVersionedStore(blobs)` builds it over a `BlobsStore` (the part of Netlify's `Store`
    it uses) and **never believes a write's answer**: it uses `set`, never `setJSON`; reads with
    strong consistency and refuses a missing or empty ETag (an empty `onlyIfMatch` would write
    unconditionally); stores every value with a fresh nonce and, after a write that claims to have
    won, reads the key back and counts a win only if the nonce is its own
    (netlify/primitives#741: a failed write reporting `modified: true`); settles a write that threw
    by the same read-back and rethrows only when the write plainly did not land.
  - `BlobKeyedLock`: work is queued in process first (order, one poller per key), then a lease
    `lock-<namespace>-<hash of key>` is created with `saveIfAbsent` or taken over with `saveIfVersion`
    once expired or released; `ttlMs` (30 s) is renewed every third of it while work runs; release
    overwrites it with an expired lease only if its version is still ours; a waiter gives up with
    `LockTimeoutError` after `acquireTimeoutMs` (60 s). Leases are as exact as the instances' clocks.
  - `BlobEphemeralStore`: each entry holds its expiry; `take` wins by overwriting it with a tombstone
    conditional on the version it read, so one racing taker (on any instance) gets the value. Keys
    are hashed (`hashedKey`), so a secret is never a blob's name; tombstones stay until overwritten.
  - `BlobAttemptLimiter`: a key's failure times, appended by compare-and-swap and recorded again after
    a lost race, dropped after five (best effort: a limiter must not turn a wrong code into a 500).
  - Tests use `testing/fakeBlobs.ts` (`FakeBlobs`: ETags, atomic `onlyIfNew`/`onlyIfMatch`, calls that
    yield so writers interleave, and `inject(...)` faults: a write that claims a win without writing,
    one that lands then throws, one that throws without writing).
  - **Compare-and-swap state** (no lock, so any number of instances can share it).
    `DocumentStore` has `loadVersioned(key)` (bytes and an opaque version) and `saveIfVersion(key,
data, version)` (`true` only for the one writer whose version is still current), beside
    `saveIfAbsent`. Memory uses a counter, files a content hash (atomic within one process only),
    and `NetlifyBlobStore` the ETag with `onlyIfMatch`; it never believes a write's answer (no
    `setJSON`, no empty ETag, and after a claimed win it reads back and requires our bytes and the
    returned ETag), so netlify/primitives#741 cannot make two writers win. All three run one suite
    (`storage/__tests__/versionedStore.test.ts`).
    **Refresh tokens:** `RefreshTokens.rotate` overwrites the record with a spent marker
    `saveIfVersion`; the one racer that wins deletes it and issues the new token.
    **Usernames:** `reconcileUsername` claims `username-<hash>` with `saveIfAbsent` (already ours
    after a crash counts as won), loses to another owner by recording a `SyncFailure`, then frees the
    old name only if it is still ours and writes `user-username`; each step is safe to repeat.
    **Access lists:** `BookAccessRepository.create` (first sync makes the owner, `saveIfAbsent`) and
    `modify(bookId, change)` (read, apply a pure `change`, `saveIfVersion`, start again when another
    writer got in first, 50 tries), and each `user-<id>` index is a loop too. `BookService.change`
    uses `modify` and then mirrors the list into the book document inside the `books` lock,
    **reading the list there**, so two changes mirroring in either order leave the newer one. User
    and book documents still run under the `users` and `books` locks.
    `testing/fakeBlobs.ts` is the Netlify `Store` in memory for the adapter and for tests that
    share one service between instances with separate locks (`bookService.test.ts`,
    `userRepository.test.ts`, `oauth.test.ts`).
- **Sync on the edge** (`packages/server/src/edge/`, `docs/serverless-plan.md` PR 4 and 6):
  `createSyncApp` builds a Hono app with CORS, `POST /sync` and `/books` over `BookService`, a
  `UserRepository` (it only reads accounts and usernames) and a verify-only key ring, so it imports
  no passkey, OAuth, admin, AI or Postgres code. `buildSyncApp(env)` wires it to the site's Netlify
  Blobs (documents, accounts, access lists, the public keys, blob-backed locks) from `NETLIFY_PROJECT_ID`,
  `PUBLIC_URL`, `CORS_ORIGINS` and `SERVER_TIMING`; `src/netlify/edge-functions/sync.ts` and
  `src/netlify/fallback-functions/sync.ts` are the two thin wrappers (edge, and the Node fallback;
  a build deploys one of them, see Netlify deployment). **What it does not serve it passes on:** an empty 404 with
  `x-chefe-passthrough` (`edge/passthrough.ts`: `passthrough`, `isPassthrough`, `handleEdge`, which
  calls `context.next()`), for `/users`, `/auth`, `/oauth`, `/recipes`, `/ai`, `/server-user` and
  `GET /books/:id/access` (its `licensed` flags need the admin database). A real 404 from a books
  route is not marked. `createSyncRoutes` and `createBooksRoutes` take the narrow `SyncAuth` /
  `BooksAuth` (built into token options by `authOptionsOf`), not `AuthServices`. Tests:
  `createSyncApp.test.ts` (routes, key rotation, the import allowlist for `createSyncApp.ts`,
  `buildSyncApp.ts` and the edge wrapper, and that no signing code is reachable),
  `nodeAndEdge.test.ts` (the full Node server and the edge app over the same stores agree on books,
  roles, owners' names and requests) and `netlifyWrappers.test.ts` (mocks `@netlify/blobs`, which
  refuses outside Netlify). `npm run bench:edge` measures token verification and `/sync` CPU by book
  size; results and the verdict are in the plan. Server code that must stay edge-safe imports
  `MemoryAttemptLimiter` from `@recipe-book/admin/attemptLimiter` (a subpath export), never the
  package barrel, and `Buffer` from `node:buffer`.
- **API function** (`packages/server/src/api/`, `src/netlify/functions/`, `docs/serverless-plan.md` PR 7):
  everything the edge does not serve, as a Netlify Function with no listener, console or timers.
  `openApiApp({ config, db, stores, ... })` builds the full app (`createApp`) over shared stores and
  the hosted admin database, and `handle(request)` answers one request after `refreshIfStale` on the
  `SigningKeyHolder` (`auth/signingKeyHolder.ts`, also what `startServer` uses: `ring()`, `refresh()`,
  and `refreshIfStale()`, which never rejects, keeps the old keys on a failed load and waits 5 s to
  retry). `openApiAppFromEnv(env)` (`api/apiEnv.ts`) checks a function's settings (Blobs and a
  `postgres://` `DATABASE_URL`), opens the database with `FUNCTION_POOL_MAX` (2) connections, never
  migrates, and builds the stores with `createNetlifyStores(siteId)` (`storage/netlifyStores.ts`;
  `server_keys`, the signing seeds, is a function so only code that signs opens it).
  `functions/api.ts` opens the app on its first request and forgets a failed open;
  `functions/sweep.ts` is `@hourly` and calls `runSweep` (rotate and publish the token keys, finish
  idle AI jobs, clear old prompts and answers; any number may run at once). Each function declares
  its `path` in its own `config`, and `netlify/__tests__/functions.test.ts` checks that every route
  is claimed by exactly one of the edge and the API, and of the fallback and the API (the API takes
  `GET /books/:book_id/access`; the edge excludes it). `npm run db:migrate --workspace
packages/server` (`scripts/dbMigrate.ts`) migrates the admin database and is run at deploy, never
  at a function's cold start. `createPgDb` / `openDb` take a pool size.
- **Admin console function** (`packages/admin/src/web/http.ts`, `packages/server/src/api/openConsoleApp.ts`,
  `consoleEnv.ts`, `src/netlify/console-function/admin.ts`, `docs/serverless-plan.md` PR 8): the console's
  handlers keep their Express shape over a small web-standard layer, so about 4,000 lines of pages
  did not change. `adminRouter()` (`get`, `post`, `use`) and `adminExchange` give each handler an
  `AdminRequest` (`params`, `query`, lower-case `headers`, the decoded urlencoded `body` (64 KB,
  else 413; undefined for anything else), `ip`) and an `AdminResponse` (`status`, `set`, `type`,
  `send`, `json`, `redirect`, `cookie`, `clearCookie`; `finish()` makes the `Response`). One request
  object lasts the whole request (middleware keys what it learns on it, as `adminOf` does).
  `clientAddress` names the visitor: by default the Node connection and `X-Forwarded-For` through
  `ADMIN_TRUST_PROXY` (`web/clientAddress.ts`, the walk Express's `trust proxy` did, with
  `node:net`'s `BlockList`), on Netlify the `x-nf-client-connection-ip` header. `openConsoleApp`
  builds it over the server's own stores (the `BookUserDirectory` through `createAuthServices` and
  `BookService`, a secret box from `server_keys`, login limits in shared coordination, a signing ring
  that throws if used, `createDatabaseJobControl`: pause and stop are stored in the database; a step
  running on another instance is not aborted until PR 10 or 11). `openConsoleAppFromEnv` also needs
  `ADMIN_PUBLIC_URL` (its default is local, and it is the one origin changes are accepted from).
  **The console is a Netlify site of its own** (its function answers `/*`; its folder holds that
  file alone), so it needs the data site's `NETLIFY_PROJECT_ID` and a `NETLIFY_BLOBS_TOKEN`
  (`storage/blobsToken.ts`, read where used, not a server setting; `NetlifyBlobStore`,
  `createNetlifyStores` and `createNetlifyCoordination` take it, and `createDocumentStore` reads it,
  so `npm run admin:setup` works against the hosted data from a laptop).
- **Netlify deployment** (`docs/netlify-deploy.md` is the runbook; `docs/serverless-plan.md` PR 13).
  Two sites from one repository: the app (`netlify.toml`) and the admin console
  (`netlify/console/netlify.toml`, the site's package directory). `packages/server/src/netlify/build.ts`
  bundles every function into one self-contained file under `packages/server/dist/netlify/<site>/`
  with esbuild (Netlify's bundler writes the workspace packages' compiled files over one another);
  PGlite is stubbed out, the edge bundle leaves only `node:` imports, and the console's `admin.css`
  is copied beside its bundle. `planBuild` decides from the environment: no functions on the app site
  without `CHEFE_BACKEND=on`; none for a preview or branch build without
  `CHEFE_BACKEND_PREVIEWS=on` (Blobs are shared by every deploy); `CHEFE_SYNC=function` moves `/sync`
  off the edge; only a production build of the app site migrates,
  after bundling.
  `scripts/buildNetlify.ts app|console` is the build command's last step and fails on a setting in
  `missingSettings` left unset. **No function path may be a page of the web app** (a function answers
  first): the API takes `/recipes/extract`, not `/recipes/*`, and `functions.test.ts` checks every
  route of `web/src/routes.ts`. A new function goes in `build.ts` too; `build.test.ts` builds and
  loads the bundles outside the repository. It has run on a test pair of sites (December 2026); the live site serves the web app alone.
- **Key split** (`auth/verifyKeys.ts` vs `auth/signingKeys.ts`, serverless PR 5): a process that only
  checks tokens needs no secret. `VerifyKeyRing` (`find`, `jwks`; may be empty) is what `verifyJwt`,
  `authenticateRequest` and `/.well-known/jwks.json` take; `SigningKeyRing extends` it with the
  secret keys and `current()`. Public keys live in their own store, `public_keys` (key
  `token-public-keys`, `{ keys: [{ kid, public_key, created_at }] }`), apart from `server_keys`
  (the seeds). `loadAndPublishSigningKeys(keyStore, publicStore, options)` is what every Node process
  calls instead of `loadSigningKeys`: it publishes before any token is signed with a new key.
  `publishVerifyKeys` merges by `kid` into what is there, drops the expired, and writes by
  compare-and-swap only on a change, so an instance holding an older ring can never remove a newer
  key and several publishers converge. The edge uses `createVerifyKeyReader(store)`: `ring()` is
  cached per instance (60 s) and read on use, `reload()` (at most every 5 s, so forged `kid`s cannot
  flood the store) is what `authenticateRequest` calls once, through `RequireUserOptions.reloadRing`,
  for a token naming an unknown key. A failed read keeps serving the cached keys. Nothing published
  yet is an empty ring (every token is refused); unreadable published keys throw.
  `authenticateRequest` is therefore **async**. The long-running Node server still reloads its own
  keys hourly (and republishes).
- Settings: `REFRESH_TOKEN_TTL_DAYS` (30), `WEBAUTHN_RP_ID` (the web app's domain), `WEBAUTHN_RP_NAME`,
  `OAUTH_CLIENT_ID` (`chefe-web`), `COOKIE_SAME_SITE` (`lax`; `none` across sites). Ceremonies must come
  from one of `CORS_ORIGINS`.

- **Tokens** (`auth/jwt.ts`): JWS compact JWTs signed with **ML-DSA-65** (`alg: "ML-DSA-65"`,
  `@noble/post-quantum`). `issueAccessToken(ring, { issuer, user_id, ttl_seconds })` and
  `verifyJwt(token, ring, { issuer, audience })`, which never throws and accepts only that exact
  `alg` and a `kid` in the ring (no `alg: none`, no algorithm swap). Claims are `AccessTokenClaims`
  (`iss`, `sub`, `aud`, `iat`, `exp`, `jti`, `scope`, `device_id?`); `iat`/`exp` are JWT NumericDates
  in **seconds** (RFC 7519), the one exception to `number.epoch` milliseconds. A token is ~4.6 KB.
- **Signing keys** (`auth/signingKeys.ts`): `loadSigningKeys(store, options)` keeps 32-byte seeds in the
  `server_keys` store, makes the first key on a new server, rotates after `TOKEN_KEY_ROTATION_DAYS`,
  and drops a retired key once its tokens have expired. It refuses to overwrite keys it cannot read.
  The server reloads them hourly. Whoever can read that store can mint tokens.
- `GET /.well-known/jwks.json` (`routes/wellKnown.ts`) publishes the public keys (`kty: "AKP"`).
- Settings: `PUBLIC_URL` (the server's own address: token `iss`/`aud`; must not change once in use),
  `ACCESS_TOKEN_TTL_SECONDS` (3600), `TOKEN_KEY_ROTATION_DAYS` (90).
- **The HTTP layer is Hono** (`http/createHttpApp.ts`, `docs/serverless-plan.md` PR 2, done): the
  server's app is web-standard (`Request` → `Response`), so the same routes can run on Node, Deno and
  Netlify. `createApp` returns `app` (the Hono app, `HttpApp`) and `listener` (a Node request
  listener, which `supertest` and `http.createServer` take; `TestServer.app` is this listener).
  `startServer` serves `app.fetch` with `@hono/node-server`. `createHttpApp` adds CORS and
  `/.well-known`, then calls `createApp`'s `routes`, which mounts one `Hono` instance per path with
  `app.route`: `/auth` (`createAuthRoutes`), `/oauth`, `/users`, `/sync`, `/books`, `/recipes`, `/ai`
  and, with an admin database, `/server-user` (which also holds the license routes). Routers are
  tested with `app.request()` or through the listener. Always pass `NODE_ADAPTER_OPTIONS`
  (`overrideGlobalObjects: false`) to `serve` and `getRequestListener`, so the adapter does not swap
  the process's global `Request` and `Response`. The app is `strict: false`, so `/books/` and
  `/books` are one route. Express is gone from the repository: the admin console is Hono too.
  - **Bodies:** a router reads its body with `readBody` (`http/readBody.ts`: JSON or form, `undefined`
    for none, 400 for JSON that does not parse, 413 over `MAX_BODY_BYTES`, 10 MB). It reads the
    stream in pieces and stops at the limit, because Hono's `bodyLimit` wraps the request in a native
    `Request`, which the Node adapter's requests cannot be. Answer with `c.json`, and turn a
    service's numeric status into one `c.json` accepts with `errorStatus` (`http/errorStatus.ts`).
  - **Authentication:** the check is `authenticateRequest` (`middleware/authenticateRequest.ts`), a
    pure function of the request's method, `Authorization`, `Cookie`, `Origin` and `X-Chefe-User`
    headers that answers `ok`, `anonymous` or `refused` with a status. `createAuthenticate` /
    `authOf` / `optionalAuthOf` (`middleware/requireUser.ts`, a `Hono<AuthEnv>`) adapt it to Hono.
  - **Cookies** (`auth/cookies.ts`) take a Hono `Context` (`setCookie`/`deleteCookie`, with `Max-Age`
    capped at 400 days, which Hono otherwise refuses, and an epoch `Expires` kept on clearing) and
    read the `Cookie` header as a string.
  - **A client that goes away:** `c.req.raw.signal` aborts when the connection closes before the
    answer, which is what `/recipes/extract` and the AI steps pass on so the work can stop.
- **Storage namespaces** (`createDocumentStore(engine, namespace)`): `books` keeps its original
  layout (`./data/<id>.yjs`, Netlify `recipe-books`); `users`, `server_keys`, `book_access` and
  `auth_state` get `./data/<namespace>/` or a `chefe-<namespace>` Netlify store. Every store refuses
  a key outside `[A-Za-z0-9_-]{1,128}` (`assertSafeKey`), so a request can never name a path, and
  `/sync` refuses such a `book_id` with 400. `saveIfAbsent(key, data)` writes only a new key (a
  `wx` file, Netlify's `onlyIfNew`) and says whether it did, so of several racing writers one wins.

### Users on This Device (`useDeviceUsers`)

Someone has to be using the device before any book shows: `Root` renders `SelectUserPage` ("Who is
cooking?") until a user is active, then a `UserSession` (keyed by the user, so switching remounts
it) with the book flow below. Books are shared by everyone on the device (a device is a trust
boundary), so the book picker and the open book are the same for every user. No server is involved.

- **The list** is `localStorage` `chefe_users`: `{ users: [{ id, name, device_id,
has_short_password, created_at, last_used_at, licensed? }], active_user_id? }` (`storage/userRegistry.ts`,
  validated per entry like the book list). `name` and `has_short_password` are caches of the
  account; `useUserAccount` refreshes them whenever the account changes. `licensed` caches
  `useLinkedServers().licensed` (written by `UserSession` once the servers have said), so the user
  picker can show the badge before anyone is signed in.
- **The account** is the user's own Yjs document in IndexedDB (`user-<id>`, `storage/userDatabases.ts`),
  holding the signed account log from `packages/shared/src/account/`. It leads; the list only caches.
- **Device keys:** every user on a device gets **their own** device id and ML-DSA-87 key, so one user
  can never sign another's account changes. The 32-byte seed is kept in the `chefe-device-keys`
  IndexedDB database (`storage/deviceKeyStore.ts`, base64url, one record per user) and never synced.
  `createDeviceUser` stores the seed before the document and removes it if the document fails.
  `signUserChanges(doc, userId, changes)` signs with it, refusing when the key is missing or no
  longer on the account.
- **Short password** (optional): set when the user is created (typed twice; it cannot be recovered)
  or on `/profile`. `unlockDeviceUser` checks it against the hash **in the account**, never the
  cached flag; a stale cache that said "none" is corrected. Changing it needs the current one.
  Hashing takes seconds on the tablet, so both pages pass an `AbortSignal` and abort on unmount.
  `useUserAccount`'s `rename` and `setShortPassword` wait for the user's document to load before
  they read or sign anything, so the current short password is always checked against the loaded
  account, never an empty document; `/profile` shows "Loading your account…" in place of its forms
  until then.
  There is no way to remove a short password yet (the account log has no change for it).
- `useDeviceUsers()` gives `users`, `activeUser`, `createUser`, `unlockUser` (→ `UnlockResult`:
  `unlocked | password_required | wrong_password | no_account`), `signOut`, `updateUserCache`.
  `useCurrentUser()` (`contexts/userContext.ts`) gives the active `user`, their live `account`,
  `rename`, `setShortPassword` and `switchUser`.
- **Switching user** (the header's `UserMenu` → "Switch user", or "Switch user" on the book picker)
  closes the open book and goes to `/`, so the next user starts at the book picker. The close is
  committed with `flushSync` before signing out: signing out unmounts the session, and a state
  update still queued on an unmounting component is dropped along with the registry write in it.

### Linked Servers (`useLinkedServers`)

The account can live on sync servers too. The protocol is shared (`packages/shared/src/account/`):
`createUserServerApi({ server, clientId, transport })` (`serverApi.ts`) checks every answer and,
on a 401, refreshes the session once through the refresh cookie; the flows in `serverFlows.ts`
(`linkServer`, `logIn`, `syncUserDoc`, `joinFromNewDevice`, `approveDeviceRequest`) take that API,
a `PasskeyAuthenticator` and an `AccountSigner`, and return a `FlowResult` naming the failed
`step`.

- **Linking** signs `set_username` and `link_server` into a **copy** of the user document, runs the
  passkey ceremony, signs `add_passkey`, and applies the server's copy to the real document only
  once the server has accepted it, so a taken username or a cancelled passkey leaves the account
  as it was. A server's copy is always checked with `checkUserDocUpdate` before it is applied
  (`applyServerUserDoc`).
- **Linking again** (after unlinking, or from the link form while logged out): on `user_exists`,
  `linkServer` logs in with the old passkey (naming the username, so only this server's passkeys are
  offered; one the server does not know, as after a rename, offers them all), checks
  it is this user's (else logs out), and syncs the signed copy; no passkey is made. With a session
  still open the server offers one, which the authenticator refuses (`InvalidStateError`) when it
  holds theirs, so `linkServer` only syncs. A passkey that is gone cannot be told from a cancelled
  prompt, so both say to try again or ask the server's admin to remove the book user (console,
  Book users), after which linking joins afresh. That removal also deletes the server's books only
  they own.
- **One browser, several users.** Everyone using a browser shares its cookies, so a server session
  may be another device user's. Every request names the user it acts for (`SESSION_USER_HEADER`,
  `X-Chefe-User`, set by `createUserServerApi({ userId })`); `createAuthenticate` answers 401 when the
  token is someone else's (or ignores it, on routes where a session is optional), which the client
  shows as "logged out". Logging in replaces the other user's session on that server.
- **The web side** (`server/userServerClient.ts`): `fetchTransport` sends `credentials: "include"`,
  so tokens stay in HttpOnly cookies; `browserPasskeys` checks the server's WebAuthn options with
  ArkType (`server/webauthnOptions.ts`) before `@simplewebauthn/browser` uses them;
  `discoverServer(address)` reads `/.well-known/oauth-authorization-server` and links its `issuer`.
  `OAUTH_CLIENT_ID` is in `config.ts`.
- `useLinkedServers(doc, userId, account, deviceOnAccount, deps?)`, run by `UserSession` and given
  to pages as `useCurrentUser().servers`, syncs every linked server when the account loads, after
  every change made on this device, when the page becomes visible, and on `syncNow`; one pass at a
  time. Each server has a `ServerStatus` (`idle | syncing | synced | logged_out | refused | invalid |
unavailable`). A refusal is recorded on the account as a `SyncFailure` (written with
  `SERVER_ORIGIN`, so it does not set off another sync; the other servers are synced once more so
  every device sees it) and cleared by the next sync that works; `dismissSyncFailure` forgets one.
  It also links, logs in and out, unlinks (signed, and sent to that server before it stops), and
  lists, approves and declines device requests (only on a device that is on the account).
- **A new device** joins from "Log in from a server" on the user picker (`joinFromServer`,
  `useDeviceUsers().joinUser`): a passkey login, a new key (`newDeviceKey`), the account stored here
  (`adoptDeviceUser`) and a signed `DeviceRequest`. `useUserAccount().deviceOnAccount` is false until
  another device approves it; `signAccountChanges` refuses to sign until then, and the Servers page
  says so. While the account is still loading the Servers page passes `LinkedServers` `deviceOnAccount`
  `undefined`, which shows neither the waiting note nor linking and unlinking.
- The Servers page (`/servers`) shows `LinkedServers` (`components/linked_servers/`); see
  Servers Menu and Page.
- **Server AI licenses.** After each sync that works, `useLinkedServers` asks the server for the
  user's server user (`GET /server-user`; a 404 means the server has none) and keeps it on the
  `LinkedServer` as `server_user` (`undefined` until known, forgotten on logging out). Any other failure sets `server_user_error` in its place, so an earlier answer is not shown as current; `ServerAiLicense` shows it (`serverUserError`) with "Check again" until a check works.
  `licensed` is `true` once any server says so, `false` once all have said not (`licensedOn`);
  `refreshServerUser(server)` asks again. Under each logged-in server `LinkedServers` (given
  `apiFor` and `onRefreshServerUser`) shows `ServerAiLicense` (`components/server_ai_license/`,
  which takes only the license methods, `ServerLicenseApi`): the running licenses, or asking for
  one (a kind, an email address or phone number checked with the code the server sends, then
  pending with "Check again" and Withdraw; a declined request is noted), plus "Make a link code"
  for a linked user or a link code field for one with no server user yet. Its tests pass
  `fakeServerUsers(...).methods` straight in.
- **`LicensedBadge`** (`components/licensed_badge/`) is a "⚡️" (`role="img"`) whose title says
  "Server powered! (can use AI features)", the same for everyone. It appears in the header's `UserMenu` (`licensed`), on the user picker
  (from the `chefe_users` cache) and in the Sharing member list.
- A component that ignores results after unmounting sets its `mounted` ref in an effect on every
  mount, not only in the `useRef` initial value: StrictMode mounts, unmounts and mounts again, and a
  ref left `false` drops every later result (and leaves buttons disabled).

### Servers Menu and Page

- **The header's user menu** has a "Servers" item (`ServersMenu`, `components/servers_menu/`):
  pressing it opens `/servers`. Its list flies out to the left on hover or keyboard focus, and stays
  open beneath it where there is no hover (touch, mobile view), like "Switch Books". Each linked
  server shows its address, "⚡️" when AI requests go to it, "Connected" / "Not connected" /
  "Connecting…" (while syncing, `last_status`), the last errors, "Use for AI", and "Connect" or
  "Retry" (`connect(server)`: logs in when there is no session, straight from the press as a passkey
  needs, else syncs again). "🔌 Connect to Server" opens `/servers` with
  `location.state.linkServer` (`routes/serversState.ts`), which focuses the link form's address.
- **Errors in the menu** are `LinkedServer.error` (the last sync or log in; a sync that works clears
  it) and `ai_error` (why AI failed; kept through syncs). Closing the user menu forgets both
  (`clearErrors`).
- **The menu opens itself** each time `menuRequests` goes up (`reportAiFailure`): it takes the focus,
  so Escape closes it and gives the focus back, and it rises above a modal that is showing (CSS in
  `UserMenu.css`, which hides the rest of the header meanwhile). It also syncs that server, to say
  whether it is still connected. Leaving for the Servers page from there closes an open dialog with
  the page it was on.

### Book Sync (`useBookServerSync`)

A book syncs with each of the user's linked servers **that it is on**: a server whose access list the
book carries (the `book_access` mirror). A book is never uploaded by itself; "Put this book on
<server>" on Book Settings does the first sync, which makes the user its owner there.

- **The flow** is shared (`packages/shared/src/account/bookSync.ts`): `syncBookDoc({ api, doc,
book_id, user_id })` sends the whole book (nothing when the mirror says the user is a viewer) and
  applies the server's whole copy with `SERVER_ORIGIN`, so it is never undone and never sets off
  another sync. A 403 is asked again without an update, which tells a viewer (whose role was just
  lowered) from someone with no role (`no_role`). `fetchServerBook` fetches a book sending nothing.
  `UserServerApi` has `syncBook`, `listBooks`, `bookOwners`, `bookAccess`, `requestRole` (answers
  with the request), `approveRequest` and `declineRequest`.
- `useBookServerSync(doc, whenSynced, bookId, userId, linked, deps?)`, run by `AuthenticatedShell`
  and given to pages through `BookServersContext` (`useBookServers()`), syncs once the book has
  loaded, `debounceMs` (2 s) after the last edit made here, when the page comes back into view,
  every `pollMs` (30 s) while in view, and on `syncNow`; one pass at a time. Each server is a
  `BookServer`: `on_server`, a `BookServerStatus` (`idle | syncing | synced | no_role | logged_out |
refused | unavailable`), the mirrored `access`, the user's `role`, and `my_request`. It also
  shares to a server, asks for a role, withdraws, approves (with a role) and declines; after each
  it syncs that server so the mirror shows the result. `pendingRequests` counts requests on
  servers where the user is an owner, shown on the nav menu's "Book Settings" item.
- **Someone with no role cannot sync the book**, so their own request reaches them in the
  server's answer to it (kept in memory until withdrawn or a role arrives) or in the mirror once an
  owner on the same device syncs. A reload forgets it; asking again replaces it on the server.
- **Book Settings → Sharing** is `BookServers` (`components/book_servers/`): per server, the
  user's role and last sync, owners' requests with a role to grant, Approve and Decline; for no
  role, the owners' names and "Ask for a role"; and "Put this book on …". A member also sees the
  book's members there (`loadMembers`, from `GET /books/:id/access`) with their roles and the
  licensed badge. `Members` fetches again when `loadMembers` changes, so its owner keeps it stable
  (`useCallback`, as `routes/settings.tsx` does).
- **Books on a server, not on this device** are listed on the book picker under "On your servers"
  (`useServerBookList`, from `GET /books` on every linked server). "Get <book>" fetches it,
  stores it in IndexedDB (`storeServerBook`, before the book is opened, so opening never seeds an
  empty book with its own `book_meta` and kitchenware), and then lists and opens it
  (`useBookRegistry().addBook`).
- Web tests drive the fake server's book endpoints (`fakeUserServer`: `books`, `access`), which
  check updates with `checkBookUpdate` and mirror the access list like the real server.
  `e2e/ShareBook.spec.ts` runs two users on one device: one shares a book, the other asks for a role,
  the first approves.
- Web tests use `server/__tests__/fakeUserServer.ts`, an in-memory server that checks updates like
  the real one, keeps device requests by the same shared rules (pass `{ now }` to control their
  expiry), and skips the WebAuthn cryptography. `e2e/LinkServer.spec.ts` runs two browsers
  against the real server (Playwright starts it in memory) with Chrome's virtual authenticator, and
  links two servers with one authenticator (the second is on `127.0.0.1:3021`,
  `e2e/secondServerSettings.ts`: cookies ignore ports, so two servers on one host take each other's
  sessions).
  `e2e/ServerAdmin.spec.ts` runs against a second server (`testing/e2eServer.ts` on ports 3011 and
  3012, settings in `e2e/serverAdminSettings.ts`, which also computes TOTP codes): a book user
  asks for a license with a code read from the server's outbox file, the bootstrap admin logs in
  and approves it, the badge appears, and an organized ingredients import shows up as a done job
  with its steps on `/jobs`.
- Tests that render `Root` put an active user in `chefe_users` first; tests that create users use
  `fake-indexeddb` (`globalThis.indexedDB = new IDBFactory()`) and cheap argon2 `params`.

### Books on This Device (`useBookRegistry`)

Which books exist on this device, and which one is open, is device-local state kept in `localStorage` under `chefe_books` as `{ books: [{ id, name, created_at, last_opened_at }], active_book_id? }` (`packages/web/src/storage/bookRegistry.ts`, validated by `BookRegistry`). Each book's content is its own Yjs document in IndexedDB (`book-<id>`); the registry only says which exist here. One key holds the list and the active id so they cannot disagree. Reading keeps every valid entry and drops (with a warning) only a malformed one, so a single bad entry never hides the other books.

- `useBookRegistry()` (`hooks/useBookRegistry.ts`) returns `books` (most recently opened first), `activeBook` (`null` shows the picker), and `createBook`, `addBook` (a book fetched from a server), `openBook`, `closeBook`, `renameBook`, `deleteBook`. It reads once on the first render and writes every change through. An earlier build's single `ecookdeck_book` key is adopted as the open book and then removed.
- **The document's name leads; the registry's name is a cache** so the picker and header can show it before the document loads. `useSyncBookName` copies `book_meta.name` into the cache when the document syncs and whenever it changes. The open book is renamed with `setBookName(doc, …)` (`RootContext.onRename`); a book that is not open with `writeBookName(id, name)`. Renaming never changes a book's id. Renaming also stamps `book_meta.updated_at`. `deleteBookDatabases` starts its deletes together, so a legacy database blocked by another tab can reject the call after the book's own database is already gone (the legacy ones only hold data already merged into the book).
- `loadBookDoc(bookId)` (`storage/bookDatabases.ts`) opens another book's document without making it the open one, and its `dispose()` waits for pending writes. Never use it for the book open in this tab — use the live document. `deleteBookDatabases(id)` removes a book's document and the legacy databases (it rejects if another tab holds one open); `deleteBook` deletes the data **first** and only then forgets the book, so a failed delete leaves it listed to retry, and the picker shows why a rename or delete failed. Deleting is only offered from the picker, where no book is open.
- `SelectBookPage` is the picker (list, "✎" rename, "✕" delete behind a `DeleteBookModal`, and a "Create book" form). The nav menu's "Switch Books" item returns to it, and the books listed under that item open directly. Its optional `error` prop shows why deleting the open book failed.
- **Book settings** (`/settings`, `BookSettingsPage`, reached from the nav menu's "Book Settings" link) edits the open book: a name field closed with ↩/✔︎ (✔︎ calls `RootContext.onRename`; a blank name shows the shared `.field-error`; the field follows the book's current name until the user types) a "Sharing" section (`BookServers`, see Book Sync), and a "Delete this book" button that opens `DeleteBookModal`. `RootContext` carries `bookId`, `bookName`, `onRename` and `onDelete`.
- **`DeleteBookModal`** (`components/delete_book_modal/`) is the one deletion confirmation, shared by the picker and the settings page. It says the delete cannot be undone on this device and is not applied automatically to other devices or a sync server; Enter cancels.
- **Deleting the open book** (`Root.deleteOpenBook`): the open book's IndexedDB database is held open by this tab, so the delete cannot run while the book is mounted. `deleteOpenBook` records the id in a ref, calls `closeBook()` (which shows the picker and unmounts the shell, closing the database) and navigates to `/`; an effect then runs `deleteBook(id)` once `activeBook` is `null`. A failure is shown on the picker through `error`, with the book still listed to retry.
- Tabs do not listen for `storage` events, so two tabs can disagree about the open book until reload.

### Undo (`useBookUndoManager`)

One `Y.UndoManager` covers the whole book, so a single history spans the ingredients list and the recipes tree. It is created by `useBookUndoManager(doc)` in `AuthenticatedShell` — so it survives page navigation and every book open starts empty — and provided through `BookUndoContext` (`useBookUndo()` gives `{ undo, redo, canUndo, canRedo, stopCapturing, runAsStep }`); the header's "↩ Undo" and "↪ Redo" buttons drive it (each reads "✕" and is disabled when there is nothing to undo or redo). The scope (`getBookUndoScope`, `packages/shared/src/yjs/undo.ts`) is `ingredients`, `containers`, `labels`, `recipe_labels`, `recipes`, `recipe_folders`, `book_settings` and `book_meta`.

- **Sessions are not undoable.** `sessions` and `session_item_states` are outside the scope on purpose: ticking a step while cooking is run-state, not an edit to the book. Saving a recipe version from a session writes to `recipes` and is undoable. A new root map is outside the history until it is added to `getBookUndoScope`.
- **Only local edits are tracked** (the default `null` origin). Writes the app makes on the user's behalf use `SETUP_ORIGIN` (book setup, default kitchenware) or `MIGRATION_ORIGIN` (legacy data), and what IndexedDB loads or a sync provider applies has its own origin, so none of it can be undone, and undoing never reverts another device's edit. Use one of those origins for any new non-user write.
- **One user action is one step.** Write a multi-step action inside a single `doc.transact(...)` (creating an ingredient with new labels; deleting a label _and_ removing it from every ingredient; creating a recipe _and_ its first version). Edits within Yjs's default 500 ms of each other also merge into one step. A transaction started from inside an observer is a _separate_ transaction, so do cascades explicitly in the originating transaction rather than in an observer. `runAsUndoStep(undoManager, doc, fn)` makes `fn` exactly one step that never merges with its neighbours (for imports); components reach it as `useBookUndo().runAsStep(fn)`.
- Stores write whole JSON objects per id, so Undo restores a whole entry, not a single field.
- **Redo** is the manager's own: the redo stack fills when a step is undone and empties when a new local edit is made (so the button greys out), but not when an edit arrives from a server or another tab. A different book starts with neither stack.
- **Keyboard shortcuts** (`useUndoShortcuts`, bound in `AuthenticatedShell`; `hooks/undoShortcuts.ts` holds the pure parts): undo is ⌘Z / Ctrl+Z; redo is ⇧⌘Z / Ctrl+Shift+Z / Ctrl+Y (⌘Y is the browser's history on a Mac, so it is left alone). A shortcut is left to the browser when the key was already handled (`defaultPrevented`), during IME composition, when the focus is in a text field (`hasOwnTextHistory`: its own typing history wins; checkboxes and buttons do not count), while a modal is open (`isModalOpen`, wherever the focus is, so the book does not change under an import preview or a confirmation), or when the button it stands for is disabled.
- Tests that call `undoManager.undo()`/`redo()` on a document a rendered component is observing must wrap it in `act(...)`.

### Device-Local View State (`useLocalViewState`)

Not everything belongs in the Yjs document. State that describes how _this device_ is looking at
the book — which rows are expanded, and in future any uncommitted edit that must not sync — is kept
in `localStorage` by `useLocalViewState` (`packages/web/src/hooks/useLocalViewState.ts`), because it
is per-device, must not sync to other devices, and must not enter the undo history.

```ts
const { viewState, setViewState } = useLocalViewState(KEY, ViewStateCompanion, createDefault);
```

- Takes a `localStorage` key (one per view, `chefe_`-prefixed), an `arktype` `Companion` used to
  validate whatever is already stored, and a factory for the default state.
- Reads the stored value **lazily on the first render** rather than in an effect, so a reload paints
  the restored view directly instead of flashing the default and correcting itself.
- All storage access goes through `storage/safeLocalStorage.ts` (`readLocalStorage`,
  `writeLocalStorage`, `removeLocalStorage`), which guards both hazards: the global may be missing
  (build-time prerender) _and_ accessing it may throw even when it exists (`SecurityError` in a
  sandboxed or privacy-blocked context, `QuotaExceededError` on write). Reads happen during the
  first render, so an unguarded throw there would take the whole page down on load. Use these
  helpers for any new `localStorage` access; the book registry (`storage/bookRegistry.ts`) uses them too.
- A stored value that is malformed JSON or no longer matches the schema is logged with
  `console.warn` and replaced by the default, so an older build's key can never break the page.
  The two are reported separately — "not valid JSON" and "not the shape we expect" call for
  different fixes, and arktype would describe a corrupt string only as "not an object".
- `setViewState(prev => next)` runs its updater **inside** `setState`, so `prev` is React's pending
  state and consecutive updates in one tick compose. The `localStorage` write happens in the same
  updater: React may invoke it more than once (StrictMode, an interrupted render), but the write is
  idempotent for a given `prev` and any re-invocation is followed by the write that wins. Do not
  reintroduce a ref written during render to track the latest state — that is what this replaced.
- Tests that render a view backed by this hook must `localStorage.clear()` in `beforeEach`, since
  the state deliberately outlives an unmount.

**Prefer storing exceptions to the default, not the default itself.** `BulkRecipeViewState`
(`packages/web/src/pages/bulkRecipeViewState.ts`) stores _collapsed_ ids rather than expanded ones:
the empty state then means "fully expanded", and a folder or recipe created after the state was last
written starts expanded like everything else instead of being absent from a stored expanded set.

## Data Models (Yjs)

### Kitchenware

Kitchenware (ingredients, containers, equipment) lives in a global shared list with defaults shipped as a CSV static asset (`packages/web/public/kitchenware.csv`). The defaults are put into a book **exactly once**: on first open, `useSeedDefaultKitchenware` (run from `AuthenticatedShell` after the legacy-data merge, waiting on the promise `useEnsureBookMeta` returns so `book_meta` exists first) fetches `/kitchenware.csv` via `loadDefaultKitchenware` (`storage/defaultKitchenware.ts`) and calls `seedDefaultKitchenware` (`packages/shared/src/yjs/defaultKitchenware.ts`), which checks, seeds, and records `book_meta.seeded_defaults` in one `SETUP_ORIGIN` transaction. Because the flag is kept, a user who deletes every ingredient is not given the defaults back; a book that already holds ingredients or labels is marked without being touched; the CSV is only fetched when the book actually needs it, and a failed or empty fetch leaves the book unmarked so the next open retries. `useIngredientStore` no longer seeds anything. Tests that need ingredients call `seedKitchenwareFromCsv(doc, csv)` from `src/testUtils.ts` rather than stubbing `fetch`.

**CSV columns:** `Unique ID` (left-padded to 12 chars with `"-"`), `Type`, `Description`, `Default Measurement Type`, `Labels` ("+"-separated)

#### Names and uniqueness

Ingredient, container, and label names are matched through a **name key** stored with each entry (`name_key`, derived from `name` by `toStored` — callers never write it, so it cannot drift, and a rename updates both atomically). The display `name` is never altered.

- `ingredientNameKey` (ingredients, containers, equipment): trim, NFKC-normalize, lowercase, collapse whitespace, then singularize the **last word** (via `pluralize`, with a `NOT_PLURAL` exceptions set such as "molasses" and "hummus"), so "Cherry Tomatoes" and "cherry tomato" share a key. `labelNameKey`: the same **without** singularizing — "Spices" and "Spice" are different labels — and **with accents folded** (NFKD, marks removed), so "Café" and "cafe" are one label; ingredient keys keep accents ("jalapeño" is not "jalapeno"). Both live in `packages/shared/src/names/nameKey.ts`; bump `NAME_KEY_VERSION` whenever they or the exceptions change.
- **Unique per kind across the whole book** (not per parent). Identity is the id, never the name: a rename keeps the id, so recipe references, `parent_id`, and label sets stay valid, and an entry never clashes with itself (Tomato → Tomatoes is allowed).
- The index (`getIngredientNameIndex`, `getContainerNameIndex`, `getLabelNameIndex`) is derived in memory from the stored keys, never stored: Yjs cannot enforce uniqueness across concurrent writers, so a stored `name_key → id` map would be last-writer-wins. Duplicates that already exist are tolerated (the index lists them, lowest id first, and `IngredientsTable` flags them with `duplicateIds`) and resolved by renaming one.
- **Enforcement is in the hooks.** `useIngredientStore` / `useContainerStore` / `useLabelStore` expose `nameClash(name, exclude?)` and **throw `NameClashError`** from create / rename / merge, so no path creates a duplicate; forms check first and show `describeNameClash(...)` with the shared `.field-error` / `.field-input--error` styling. The raw shared store functions stay permissive on purpose.
- Every book carries `book_meta.name_key_version`; `useRekeyBookNames` rewrites stale or missing keys on open in one `SETUP_ORIGIN` transaction (see `rekeyBookNames`).

#### ItemLabel

- `label_type`: `"kitchenware"` — the discriminator (defaults when absent, so labels stored or exported before it existed still read; never written to Yjs, the map says which type it is)
- `id`: `KitchenwareLabelId` (branded nanoid, 7 chars)
- `name`: string — unique by `labelNameKey` (case- and accent-insensitive, not singularized)
- `kinds`: `ReadonlySet<KitchenwareKind>` — which kinds of thing this label has been used on: `"ingredient"`, `"container"` or `"equipment"`

Labels are stored in the `"labels"` Yjs map on the document root. Deleting a label cascades to remove it from all ingredient label sets (in the same transaction as the delete in `useLabelStore`, with the Yjs observer there as a backstop for deletions that arrive from elsewhere). Merging replaces multiple old IDs with a single new ID transactionally.

#### RecipeLabel

A `key:value` label on a recipe — `cuisine:chinese`, `category:condiment`, `country:brazil`, `diet_type:vegetarian`. A recipe can carry several with the same key (`category:dinner` and `category:lunch`).

`KitchenwareLabel` and `RecipeLabel` are **separate types that share a parent**: `LabelBase` (`types/label.ts`, `{ name }`), each adding its own id brand and a `label_type` discriminator (`"kitchenware"` / `"recipe"`), so code holding either narrows on `label_type`. Recipe labels are never mixed into the ingredient label vocabulary, so the ingredient pickers need no filtering.

- `label_type`: `"recipe"`
- `id`: `RecipeLabelId` (branded nanoid, 7 chars)
- `key`, `value`: non-empty strings, normalized by `labelNameKey` (trimmed, lowercased, accents folded). The key cannot contain `:`; the value can (`note:a:b`)
- `name`: always `key:value`, derived by `recipeLabelName` / `makeRecipeLabel` (`names/keyValueLabel.ts`, `types/recipeLabel.ts`), never set by hand. `parseKeyValueLabelName(text)` reads what a person typed (split on the first `:`); text with no colon is not a recipe label

Stored in the `"recipe_labels"` Yjs map as `{ name, key, value, name_key }` (`yjs/recipeLabelStore.ts`; `name` is written for the shared name-key machinery but the label's name is re-derived on read). Unique by `labelNameKey` of the name, with the same hook-level enforcement shape as the other labels: `useRecipeLabelStore` (`findOrCreate`, `findOrCreateByName`, `nameClash`, `deleteRecipeLabels`, which also takes the label off every recipe in the same transaction). The map is in the undo scope and is re-keyed with the rest on open. Export files carry them in `recipe_labels` (absent means none), imports match them by id else name key and reuse a match untouched (`recipe_labels_to_create`, entity `"recipe_label"`). Recipe labels from before this type existed (kind `"recipe"` in `labels`) are not migrated: the feature was never released.

#### Ingredient

- `id`: `IngredientId` (branded nanoid, 12 chars)
- `name`: string — unique per book by `ingredientNameKey`
- `default_measurement_value`: `Measurement` — a full value like `{ value: {1,1}, unit: "cup" }` (migrated from old `default_measurement_type`)
- `labels`: `ReadonlySet<ItemLabelId>` (stored as `string[]` in Yjs, reconstructed as Set on read)
- `parent_id?`: `IngredientId` (supports subtypes; e.g. "Shredded Cheddar" → "Shredded Cheese" → "Cheese")

#### Container

- `id`: `ContainerId` (branded nanoid, 12 chars)
- `name`: string (bowl, steamer, pot, aluminium foil, etc.)
- `labels`: `ReadonlySet<ItemLabelId>`
- `parent_id?`: `ContainerId` (supports container hierarchies)

#### Equipment

- `id`: `EquipmentId` (branded nanoid, 12 chars)
- `name`: string (oven, stove, etc.)
- `labels`: `ReadonlySet<ItemLabelId>`

**Branded IDs** use `ts-brand` phantom types (`Brand<string, "IngredientId">`) for compile-time type safety. Namespace+interface merging enables the `IngredientId` dot notation. Named IDs are left-padded to 12 chars with `"-"` (ASCII 45, below all nanoid chars) so they sort before random IDs.

### Recipe

- `id`: `RecipeId` (branded nanoid, 12 chars)
- `title`: string
- `subtitle?`: string
- `source_url?`: string (URL format)
- `parent_folder_id?`: `RecipeFolderId`
- `labels?`: `RecipeLabelId[]` — see RecipeLabel. Omitted when empty. A save that leaves `labels` out keeps the recipe's labels; an empty array clears them. `copyRecipe` copies them and `mergeRecipes` unions them
- `versions`: `RecipeVersion[]` (append-only)
- `created_at`: timestamp
- `updated_at`: timestamp

#### RecipeVersion

A snapshot of a recipe's ingredients and sections at a point in time.

- `id`: `RecipeVersionId` (branded nanoid, 12 chars)
- `recipe_id`: `RecipeId`
- `description`: string (e.g. "Untested" or "Final Version")
- `ingredients`: `RecipeIngredient[]` — top-level ingredient list (ingredient_id + optional Measurement)
- `sections`: `Section[]` — ordered list of sections containing `SectionItem`s
- `estimated_time_seconds?`: number — overrides the computed estimate (instruction durations + per-ingredient time × ingredient count)
- `seconds_per_ingredient?`: number — per-ingredient prep time; resolution chain: version value → RecipeBook `book_settings` value → `VITE_DEFAULT_SECONDS_PER_INGREDIENT` build variable → 2-minute shared default (`DEFAULT_SECONDS_PER_INGREDIENT`)
- `created_at`: timestamp
- `created_by`: string

Estimation helpers live in `packages/shared/src/math/estimation.ts` (`minimumEstimatedSeconds`, `resolveEstimatedSeconds`, `computeItemWeights`, `progressFraction`); section walkers (`collectIngredientItems`, `collectInstructions`, `computeTopIngredients`, `removeSectionItemsById`, `applySectionItemUpdates`) live in `packages/shared/src/types/sections.ts`.

#### SectionItem (recursive)

Sections contain `SectionItem[]`. Each item is one of:

- `IngredientItem` — ingredient ref, optional `amount` (Measurement), notes
- `ContainerItem` — container ref, `descriptor`, optional `ordered`, nested `IngredientItem[]`, notes
- `TextBlock` — freeform text, notes
- `Instruction` — instruction verb (mix/bake/stir), optional `description` (the step in words, shown on the session page; unlike notes it is never hidden), optional `equipment_id`, optional `ingredient_ids[]`, optional `duration_seconds`, notes
- `Section` — nested section with optional `header` and recursive `contents`

### Measurement

Always displayed as simplified integer + fraction. All operations preserve exact rational arithmetic.

```
{ value: Fraction, unit: MeasurementUnit }
```

`MeasurementUnit` belongs to a `MeasurementType` (`volume` | `weight`). Units can be converted within the same type.

### Session

An "active session" is a started recipe run. Stored in the `"sessions"` Yjs map (`packages/shared/src/yjs/sessionStore.ts`); completed sessions are never deleted automatically.

**Item states are stored separately** in the `"session_item_states"` Yjs map, keyed by `"<session_id>/<item_id>"`. Each item state is an individual entry so concurrent updates to different items merge at the CRDT entry level instead of racing on the whole session object. `getSessionYmap()` returns the sessions map; `getItemStatesYmap()` returns the item states map. The hook (`useSessionStore`) observes both maps for reactive updates. Old sessions with inline `item_states` in the session entry are still readable via backward-compat fallback in `getSession()`.

- `id`: `SessionId` (branded nanoid, 12 chars)
- `recipe_id`: `RecipeId`
- `recipe_version_id`: `RecipeVersionId`
- `user_id?`: `UserId` — the user who started it (`useStartSession` records the one using the device,
  and a user has the same id on every device that has their account). `Dashboard` lists only a
  user's own sessions, plus those from before this field, which name no one and are listed for
  everyone (`isSessionOf`). Advisory, like `book_meta`: anyone who can write the book can write any
  session. A viewer's sessions are not sent to a server, as nothing they change is
- `started_at`: timestamp
- `completed_at?`: timestamp
- `status`: `"active" | "completed"`
- `item_states`: map of item id → `{ checked: boolean, skipped?: boolean, one_off_quantity?: Measurement, notes?: string }`
- `rescale_multiplier?: Fraction`
- `rating?: number` (0–10, shown as 0–5 stars; the Dashboard sets whole stars with `rateSession`)
- `session_notes?: string`
- `review?: SessionReview` — how the completion page left the recipe: `sections`, `skipped_ids`,
  `estimated_time_seconds`, `seconds_per_ingredient`. Written by its "Done" button
  (`saveSessionReview`) and read by the Dashboard's saves. Skipped items stay in `sections` so the
  page can restore them; anything saved leaves them out. A review that cannot be read is dropped,
  not the session
- `archived_at?: number` — hidden from the Dashboard's history until unarchived (`setSessionArchived`)

`deleteSession` removes a session and its item states in one transaction. Sessions are outside the
undo history, so the Dashboard confirms first.

`completeSession` records `completed_at` and marks any item that is neither checked nor skipped as skipped, so the summary can offer to remove or keep it.

### Book Meta

Descriptive data about the book, stored in the `"book_meta"` Yjs map (`packages/shared/src/yjs/bookMetaStore.ts`) so it travels with the document.

- `id`: `RecipeBookId` — must match the book the document is opened as
- `name`: string — the display name
- `created_at`: timestamp (for books that predate `book_meta`, the first time this build opened them)
- `updated_at?`: timestamp — when the book was last renamed. It starts equal to `created_at` (a book from before the field gets one on its next open). Only `setBookName` moves it, in the same transaction as the name, so one Undo restores both; setup writes (seeding, re-keying, migration) are not the user's edits and leave it alone
- `schema_version`: integer (`BOOK_SCHEMA_VERSION`, currently `1`) — the layout version of the document; a newer value than the build understands is warned about and left alone
- `seeded_defaults?`: boolean — set once the default kitchenware has been dealt with (see Kitchenware); never cleared

`ensureBookMeta` fills in missing keys on every open (via `useEnsureBookMeta`, after the legacy-data merge) and never overwrites existing ones; it writes with `SETUP_ORIGIN` so it can never be undone, while `setBookName` is an ordinary undoable edit that also stamps `updated_at`. **`book_meta` is advisory display data, not authorization:** any writer to a Yjs document can edit any map in it, so the authoritative access list must live server-side (or in an owner-only document), never here.

### Export (`packages/shared/src/export/`)

A recipe book can export a slice of itself as JSON: some ingredients, or some recipes and exactly what they need. The buttons are "Export all" and a selection "Export" on the ingredients page, and "Export" in the recipe bulk bar; each downloads immediately (`useBookExport` → `downloadTextFile`) as `<book-name>-<ingredients|recipes>-<yyyy-mm-dd>.json` and shows an `ExportNotice` (what went in, plus warnings) until dismissed.

- **Format** (`RecipeBookExport`): `format: "chefe_book_export"`, `format_version` (1), `exported_at`, optional `source_book`, and `ingredients`, `containers`, `labels`, `recipe_folders`, `recipes`, `missing_references`. It reuses the stored-data schemas (`Ingredient`, `Container`, `KitchenwareLabel`, `RecipeFolder`, `Recipe`), so what an import validates is the shape the book stores. **`name_key` is never exported** — it is derived data and the importing book computes its own. Sets are arrays in the file; `serializeRecipeBookExport` / `parseRecipeBookExport` convert, and parsing never throws (a newer `format_version` is refused with a message).
- **Recipes export their latest version only** (history is not part of an export). The dependency closure is computed from that version alone: its ingredient list, ingredient rows (also inside containers and sub-sections), and the ingredients its steps act on; the containers it uses; **every ancestor via `parent_id`** (so "Shredded Cheddar → Shredded Cheese → Cheese" survives); the labels those carry; and the folder chain each recipe sits in (so a folder tree can be recreated). Ingredients only older versions used are left out. Equipment is not exported (ids point into a shipped list and travel inside the recipes).
- **Missing references are warnings, not errors.** Anything that names nothing in the book (a deleted ingredient, container, folder, label, a stale selection) is dropped from the copy so the file never points at something it lacks, and recorded once in `missing_references`; `summarizeExport` turns that into the sentences the notice shows. An entry that fails its export schema is skipped with a `console.warn`.
- Exports are deterministic (sorted by name, then id), pure (`buildIngredientExport` / `buildRecipeExport` take plain data; `exportIngredients` / `exportRecipes` read a `Y.Doc`), and the returned object may share structure with the book's data — treat it as read-only.
- Tests that trigger a download mock `utils/downloadTextFile` and read the file back with `parseRecipeBookExport`.

### Import (`packages/shared/src/import/`)

An "Import" button on the recipes page and the ingredients page opens `ImportModal`, which brings recipes (with what they need) or ingredients into the open book from an **export file** or from **another book on this device** (the device source reads the other book with `loadBookSource` → `loadBookDoc` and narrows it with a checklist). Steps: source → (device book: what to bring) → (recipes: destination and options) → preview → done. **Only its buttons close it:** every step gives its `Modal` `keepOpen` as `onClose`, so a stray Escape or backdrop click never loses the import.

`ImportModal` holds the dialog's state and the work; each step is drawn by its own component (`ImportSourceStep`, `ImportScopeStep`, `ImportOptionsStep`, `ImportAiProgress`, `ImportPreviewStep`, `ImportDoneStep`), each with its own `Modal`. The words for rows and recipe choices are in `importText.ts`.

- **Pipeline:** source → a validated `RecipeBookExport` (a file is parsed with `readImportFile`: 10 MB cap, never throws; a device book goes through `buildRecipeExport` / `buildIngredientExport`, so a book is just another export producer) → `planImport` (pure: works out every write, id and reference, one `ImportRow` per thing) → preview → `applyImportPlan` (only writes). `importBundle` plans against the book as it is at the moment of import, so a stale preview can never be written.
- **Local wins by default, and kitchenware can be overwritten on request.** An ingredient, container, or label the book already has (by id, else by name key — `ingredientNameKey` for ingredients and containers, `labelNameKey` for labels; the file's own keys are never trusted) is reused untouched; a label only gains kinds. New entries keep the file's id when free and get a fresh one when not, so importing the same file twice finds everything again and writes **nothing**.
- **Overwrite option** (`overwrite_kitchenware`, a checkbox on the preview step, off by default, shown when the file has ingredients or containers): a matched _ingredient_ or _container_ (by id or name key) is replaced by the file's version of its **name, labels and parent** — and an ingredient's **default amount** — keeping the book's id so every recipe reference stays valid. Rows say `update`, the summary says "overwritten", and it is part of the same single undo step (`ingredients_to_update` / `containers_to_update` hold the whole replaced entries). Labels are replaced by the file's (mapped onto the book's same-named labels, new ones created). The file's name is not applied if another entry of that kind already holds the name key, and a file parent is not applied if it would make a loop in the book (each is a warning); a file entry with no parent leaves the book's parent alone. **Labels themselves and recipes are never overwritten** — a label only gains kinds, and a recipe has its own merge choice. Two file entries that match the same ingredient or container overwrite it once. Equipment has no store, so there is nothing to overwrite.
- **Recipes** match by id, else by title within the destination folder (never against the file's other recipes). A match is `merge_version` (append the file's latest version, described `Imported from <source> on <date>`, unless the book already has that content in **any** version), `keep_both` (a new recipe, all ids regenerated), or `skip`; `on_match` is the default and the preview lets each matched recipe be overridden (`recipe_actions`). References inside imported versions are rewritten with `remapVersionReferences`.
- **Folders:** `retain` recreates the file's tree under the destination, merging into a same-named folder (or the same id) instead of duplicating; `flatten` puts every recipe straight in the destination. The destination is the chosen folder, plus an optional new folder created inside it as part of the same import.
- **Recipe labels** travel with the recipe: a recipe's `labels` are exported (the recipe labels they name go in the file's `recipe_labels`; one that names nothing is dropped from the copy and recorded in `missing_references` as `"recipe_label"`), and an import maps them onto the book's same-named recipe labels (`labelNameKey` of `key:value`) or creates them. A recipe that is merged into an existing one (`merge_version`) keeps the book's labels; local wins.
- **Folders are matched like labels, not ingredients.** Folders and recipe titles are matched by `labelNameKey` (case, spacing and accents ignored, nothing singularized), so "Dessert" and "Desserts" stay two folders. A missing reference in an imported recipe (an ingredient or container in neither the file nor the book) means the _file_ is incomplete, and the warning says so.
- **Sizes and labels.** `readImportFile` takes the file's byte size (`File.size`); its `text.length` default undercounts non-ASCII text, so callers that have the file pass its size. `source_label` is not truncated: the version description is meant to hold a long description.
- **Server AI (`ai/organize/`).** With "Use server AI" → "Organize ingredients" (off by default; it can be ticked only when a linked server can run AI for the user, and with any linked server an ingredients import stops at an options step it would otherwise skip), `collectOrganizeItems` lists each file ingredient that has candidates (`parentCandidates`: names made of some of its words, then names ending in the same word; never a name that only adds words to it). The server accepts an existing parent only when all its words are in the child's name (`isBroaderName`), so a sibling can share a new parent but never become one. Duplicates that differ only by a serving phrase ("for garnish", "to taste") are found without the model (`servingPhraseMerges`) and are not sent to it; it can also answer `same`, accepted as a merge only under `isBroaderName`. The dialog asks in batches of `ORGANIZE_BATCH_SIZE`, showing progress, with Back / Skip / Retry. `applyParentSuggestions` then applies the answers: a file-only ingredient gets a `parent_id`; one the book has is moved **only with `overwrite_kitchenware`** (a copy of the book's own entry joins the bundle so the overwrite path updates it); a new parent is created once per name key, only for two or more children whose names contain its words, with a `stableId`, and takes the parent its children shared; suggestions that would make a loop are dropped (`wouldCreateParentLoop` in `types/ancestry.ts`, also used by `planImport`). **Merges** apply only to an ingredient the file alone has (the book's recipes are never rewritten): it is left out, chains resolve to their end, and the file's recipes and child ingredients point at the target (`mergeVersionReferences`), keeping the words the target lacks as a row note (`mergeNote`) and the old default amount on rows that relied on it. **Edits** (`SuggestionEdit`: merge or put under, and a target name matched by `ingredientNameKey`, else created) replace a suggestion and skip the rules for model answers, but not the loop check; merging into a new name is a rename that keeps the labels. The preview lists every change with a checkbox and an "✎" editor (`ImportAiSuggestions`, `ImportAiSuggestionEditor`), offers to move the other rows sharing a new parent, re-plans as they change, and holds Import while an editor is open.
- **Interpret instructions (`ai/instructions/`).** Recipes only. `collectInterpretableBlocks` takes the text blocks of each recipe's latest version (not a header-less introduction ahead of other sections, and not a version the book already holds unless keeping both). The dialog asks one recipe at a time; Retry carries on from the one that failed. `applyInstructionSuggestions` replaces each accepted block, in place, with instructions: the first keeps the block's id and notes, and each takes its share of the text as `description` (the model only marks where steps start, so nothing is reworded; if its pieces are not found in order, the whole text goes on one step). Equipment comes from `COMMON_EQUIPMENT` (`shared/src/kitchenware/`), and ids the recipe does not have are dropped. The server sends one block per prompt, keeps the model's equipment only when the step's words name it (`packages/ai/src/prompts/mentionsEquipment.ts`), and reads durations from the words, in digits or written out, (`packages/ai/src/prompts/parseDuration.ts`) rather than asking the model. The dialog applies instruction suggestions **before** ingredient ones, so that a merge also repoints the ingredients the steps use.
- **Infer containers (`ai/instructions/`).** Recipes only, ticked by itself or with Interpret instructions. It goes through the same request and job kind (`interpret_instructions`): `containers` offers the types (`COMMON_CONTAINERS` in `shared/src/kitchenware/`, which the app knows by itself, so `isCommonContainer` ids are never a missing reference in an export or import), and `containers_only` leaves out the steps. `interpretRecipe` (`packages/ai/src/prompts/`) asks for both in **one prompt per recipe** (measured against sequencing them in `docs/server-ai.md`), then asks again only about what it left out: blocks with no steps one by one, or everything separately when it fails. Its answer fields are written in alphabetical order (arktype's JSON schema), so `containers` comes before `method` on purpose. A step whose words name a container's contents ("the flour mixture", `mentionedContainers`) gets all its ingredients; instructions do not refer to containers themselves. `applyContainerSuggestions` moves the loose ingredient rows, as they are, into a `ContainerItem` where the first of them was: within the one section that has most of them, at least two, and an ingredient with several rows gives them out in order, one per container. It runs after the instruction suggestions and before the ingredient ones. A failure is a `containers` row in the skipped list, and so is an answer from a server too old to infer them.
- **Starting with a recipe already here.** `ImportModal`'s `start` (`{ label, bundle, folderId? }`) skips choosing a source: the dialog opens at its options, and Back there closes it. `onOpenRecipe` adds "Open the recipe" to the last step, from the `recipe_id` each recipe's `ImportRow` carries.
- **From a web page.** For recipes, the source step also offers "From a web page (URL)": `WebRecipeForm` (`components/web_recipe_form/`, shared with the recipe creator; it needs no linked server, see Recipes from Web Pages, and its owner keeps the address). **Server AI stays off unless "Use server AI" is ticked**, and the recipe is then imported as the page has it; ticking it shows all three tasks already ticked.
- **Skipped by the AI.** `tagSkippedItems` (`ai/tagSkippedItems.ts`, applied after the suggestions) marks what the server skipped in a copy of the file: ingredients get the kitchenware label `ai-skipped` (not one the book already has, unless `overwrite_kitchenware`), text blocks get a note (`AI_SKIPPED_NOTE`). `ImportSkippedList` shows them on the preview and done steps, and the progress step counts them. Notes are not shown on any screen yet.
- **One undo step.** `applyImportPlan` is a single transaction, and `useBookImport` runs it through `undo.runAsStep` (`runAsUndoStep`), so one Undo takes back exactly the import. All failure paths belong in planning: a Yjs transaction does not roll back if it throws. Imports are never written with `SETUP_ORIGIN` — they are user edits.
- Tests that need another book mock `storage/bookSource.ts` and put a registry in `localStorage`; tests that upload use `userEvent.upload` with a `File` built from `serializeRecipeBookExport`.

### Recipe Ingest (`packages/shared/src/ingest/`)

Turns recipes from any source into the `RecipeBookExport` the Import button already reads, which then does the matching against the user's book. It is a **pipeline of documented, swappable stages and steps**; `docs/recipe-ingest-pipeline.md` is the reference (stage table, every step, how to swap one, costs). In short:

- **Stages** (`ingest/pipeline/`): a reader (source → `RecipeCandidate[]`), then per recipe `validate_candidate` → `ingredients` → `labels` → `sections` → `recipe` → `validate_recipe`, then `bundle` once. Each is `{ info, run }` (`stage(info, run)`, `Stage` in `pipeline/stage.ts`): a synchronous function plus an `info` record (`id`, `summary`, `input`, `output`, `cost` of `free | cheap | expensive`, `deterministic`). `createIngestPipeline(config)` (over candidates) and `createIngestPipelineFrom(reader, config)` build one; `IngestPipelineConfig` has `stages` (replace any by name), `ingredient_steps` and `section_steps`. `pipeline.describe()` lists everything and `report.stages` records what a run used. A stage that throws skips only its recipe, with a warning; a run never throws.
- **Steps**: `ingredients` is a chain of `IngredientStep`s over an `IngredientDraft` (`decode_entities`, `map_unit`, `recover_name`, `split_package_size`, `close_parentheses`, `convert_quantity`; `pipeline/ingredientSteps.ts`), turned into an `IngredientNormalizer` by `createIngredientNormalizer(steps)` (`baselineIngredientNormalizer` is the default chain). `sections` is a list of `SectionStep`s (`intro_section`, `ingredients_section`, `directions_section`; `pipeline/sectionSteps.ts`). `lookupStep(table)` answers lines from precomputed answers, which is how a classifier or model fits: it runs ahead of time, a run only reads the saved answers.
- **`RecipeCandidate`** (`recipeCandidate.ts`) is the source-neutral shape every reader produces: `title`, `source_url?`, `description?`, `ingredient_lines: RawIngredientLine[]` (only `raw` is required, so a scraper with just text still fits), `steps`, `labels: {key, value}[]`, `total_seconds?`, `published_at?`, `notes?`. A line may carry `notes` of its own. `ingredient_groups?` and `step_groups?` (`LineGroup`: `name`, `start`, `count`) name runs of lines or steps ("For the frosting"), which become sub-sections.
- **Building blocks** still usable on their own: `ingestIngredientLines(lines, catalog, { idSeed, normalizer? })` (`KitchenwareCatalog` dedupes by `ingredientNameKey`, can be seeded with a book's ingredients), `buildIntroSection` / `buildIngredientsSection` / `buildDirectionsSection` (steps are plain `TextBlock`s, not `Instruction`s), `RecipeLabelCatalog`, and the helpers `decodeHtmlEntities`, `parseIsoDurationSeconds`, `decimalToFraction`, `mapSourceUnit`. `assembleRecipeExport(candidates, options, config?)` is the default pipeline run once.
- **The ingredient steps are the seam for better normalizing.** The baseline trusts the source's parsed name: it only fills gaps, moves a package size stuck to the front of a name (`14 ounce) can milk`) into the notes, and flags what it guessed (`needs_review`). Splitting prep notes, merging synonyms and classifying are replacement steps.
- **Ids are stable** (`stableId(companion, seed)` in `types/ids.ts`: a pure-JS hash, same seed → same id): an ingredient's id comes from its name key, a label's from its name, a recipe's from its `source_url` (else title). The same input gives the same file apart from `exported_at`, and importing it twice writes nothing the second time.
- **Dataset reader** (`ingest/dataset/`): `datasetCsvReader` (a `Reader<string>`) and `parseRecipeDataset(csvText, options, config?)` read a `recipes_*.csv` with `papaparse`; `RecipeDatasetRow` validates a row (`\N` and blank cells removed first; the JSON columns are decoded as part of validation); `datasetRowToCandidate` builds the labels `category`, `cuisine`, `country` and `diet_type` (comma-separated values each become a label, kept as found). A bad row is skipped with a warning naming its CSV row.
- **Web page reader** (`ingest/web/`): `parseRecipeUrl` (`RecipeUrl`: an http(s) address, `https://` optional; `localhost`, `*.localhost`, `127.x.x.x`, `0.0.0.0` and IPv6 addresses are refused, in the form and by the server alike) and `justTheRecipeToCandidate(answer, url)`, which turns JustTheRecipe's JSON (`JustTheRecipeResponse`: times in microseconds, ingredients as text with the places of their parts) into a `RecipeCandidate`. `justTheRecipeLine` splits a line into amount, unit, name and `notes` (a second amount, a package size, the top of a range). A page without notes of its own is introduced by its servings and site. `webRecipe.ts` has the wire shapes (`ExtractRecipeRequest`, `ExtractRecipeResponse`) and `buildWebRecipeExport(candidate, now)`, the one conversion every web import uses: one recipe with one `RecipeVersion` that says what the page says. It runs only the ingredient steps a row cannot do without (no `split_package_size` or `close_parentheses`), and steps stay text blocks, word for word; no AI is involved. The fetch itself is `createJustTheRecipeExtractor` (see Recipes from Web Pages), ahead of the run, which stays synchronous.
- **CLI**: `scripts/parseRecipeDatasets.ts` (`npm run parse:datasets -- <file.csv> ...`, run with `jiti`) writes `<name>_folder.json` beside each CSV: one folder named after the file (underscores become spaces) holding every recipe, plus the ingredients and recipe labels they use. It re-reads the result with `parseRecipeBookExport` before writing and prints the report (with the stages used). It takes only explicit `.csv` paths; `--list-stages` prints the stages and steps with their costs.

### Book Settings

Book-wide settings stored in the `"book_settings"` Yjs map (`packages/shared/src/yjs/bookSettingsStore.ts`). All values optional; a future settings page will edit them.

- `seconds_per_ingredient?`: number — book-level default per-ingredient prep time; falls back to the `VITE_DEFAULT_SECONDS_PER_INGREDIENT` build variable (parsed in `packages/web/src/config.ts`, default 120s). Resolved by the `useBookSettings` hook.

### Users and Accounts (`packages/shared/src/account/`)

Users, servers and book roles are planned and tracked in `docs/auth-plan.md` (a stack of PRs; the
shared model is in place, the server and web parts follow). In short:

- **The account is derived, never stored.** A user document (`Y.Doc`) holds `account_log`, a
  `Y.Array` of `SignedAccountEntry` (`{ entry_id, payload, signature }`), and `sync_failures`, a
  `Y.Map` of `SyncFailure` by `failure_id`. `replayAccountLog(userId, entries)` (or
  `readUserAccount(doc, userId)`) turns the log into a `UserAccount` (`id`, `name`, `devices`,
  `known_device_ids`, `short_password_hash?`, `username?`, `servers`, `passkeys`, timestamps).
- **Every change is signed by a device.** Each device holds a 32-byte seed (never synced) from which
  an ML-DSA-87 key pair is derived (`crypto/deviceKeys.ts`); its public key is in the log.
  `signAccountEntry` signs the JSON payload in the FIPS 204 context `chefe-account-entry-v1`, and
  `entry_id` is base64url SHA-256 of the payload. The first entry must be a `create_user` signed by
  the device it adds; every later entry must be signed by a device active at that point. A failing
  entry is rejected and skipped, never fatal; a repeated one is skipped; the last device cannot be
  removed. Changes: `create_user`, `rename_user`, `add_device`, `remove_device`,
  `set_short_password`, `set_username`, `link_server`, `unlink_server`, `add_passkey`,
  `remove_passkey`.
- **`checkUserDocUpdate(state, update, userId)`** decides whether an incoming update may be applied
  (servers on every client update, clients on every server reply). It refuses an update that adds a
  root, removes or invalidates an entry, adds an entry that does not verify, leaves no account, or
  stores a malformed failure.
- **Short password** (`crypto/shortPassword.ts`): argon2id PHC string (`m=19456,t=2,p=1`) via
  `@noble/hashes`, 4–64 characters, NFKC-normalized; hashing and verifying take an optional
  `AbortSignal`, since they take seconds on the tablet. It unlocks a user on a device, never a server.
- **Ids and names** (`types/account.ts`): `DeviceId` (12), `ServerUrl` (normalized http(s) origin +
  path), `Username` (3–32 of `a-z 0-9 _ . -`, lowercased), `DeviceKey`, `Passkey`, `SyncFailure`.
- **Book roles** (`types/bookAccess.ts`): `BookRole` (`owner | editor | viewer`), `BookMember`,
  `AccessRequest`, `BookAccess` (`members`, `requests`, `updated_at`), `roleCanWrite`,
  `roleCanManage`. The server's copy is authoritative; any copy in a book document is display-only.
- **Book access mirror** (`yjs/bookAccessStore.ts`): the `book_access` root map of a book document,
  keyed by `ServerUrl` → that server's `BookAccess`, written only by servers with `SERVER_ORIGIN`
  (`yjs/origins.ts`). `readBookAccessMirror`, `readAllBookAccessMirrors`, `mirroredRole`.
  `checkBookUpdate(state, update, role, server)` is the server's check; it refuses only changes to that
  server's own mirror, so a book on two servers can carry both. Outside the undo scope.
- Tests build signed users with `testDevice(name, seedByte)` / `testUser(id, name)` /
  `testUserDoc(user, entries)` from `fixtures/account.ts` (deterministic keys, never for real use).

### Recipe Folder (formerly RecipeGroup)

Recursive tree structure for organizing recipes. Stored flat in `"recipe_folders"` Yjs map; tree built in-memory via `parent_folder_id` links.

- `id`: `RecipeFolderId` (branded nanoid, 12 chars)
- `name`: string
- `parent_folder_id?`: `RecipeFolderId` (supports arbitrary nesting)
- `tags`: string[]
- `sort_order`: `"last_modified" | "created" | "alphabetical" | "manual"`
- `manual_order?`: string[] (recipe/folder ids)
- `children?`: `RecipeFolder[]` (computed, not stored)

**Loops of parents and missing parents** can be stored. Two devices can each move a folder into the other, which is valid on each and a loop once the updates merge; one device can delete a folder while another moves a folder into it. `getRecipeFoldersFlat` (and `buildFolderTree`) put both at the top level with `detachStrandedFolders`: every folder in a loop, and every folder whose parent is missing (or unreadable), has its `parent_folder_id` left off, and folders hanging off one of those stay inside it, so all devices show the same thing. **Reading never writes**, so a parent that comes back (an Undo of its deletion) takes its folders with it until then. Every edit or removal of a folder (`updateRecipeFolder`, `deleteRecipeFolder`, `deleteRecipeFolders`, `moveRecipesAndFolders`, and an import that creates folders) first stores that same repair (`repairFolderParents`) in its own transaction, so changing one folder of a loop never pulls another back inside it, and a folder imported under a missing id takes nothing in with it. Read folders through `getRecipeFoldersFlat`, never straight from the `recipe_folders` map.

**A recipe naming a folder the book does not have** can also be stored: one device deletes a folder while another moves or creates a recipe in it. `getRecipes` / `getRecipe` leave its `parent_folder_id` off (`hasRecipeFolder`, which also counts an unreadable folder entry as missing), so every device shows it at the top level, and move, delete, export and import treat it as a top-level recipe. **Reading never writes**: the stored id stays until an edit rewrites the recipe, so a folder that comes back (an Undo of its deletion) takes the recipe with it until then. Read recipes through these functions, never straight from the `recipes` map. Because the result depends on both maps, `useRecipeStore` observes `recipes` and `recipe_folders`.

> Backward-compat aliases: `RecipeGroupId = RecipeFolderId`, `RecipeGroup = RecipeFolder`.

## UI Pages & Components

- All editor components use "↩" (cancel changes) and "✔︎" (accept changes) buttons in left-to-right order,
  following the fields they commit inline. When the row runs out of horizontal space the pair wraps
  together onto the next line, left-aligned — it is never floated to the right of the row.
- **Keyboard**: Escape closes the innermost thing that is open — the active modal (through its `onClose`),
  or the closest enclosing inline editor. Enter confirms it — the modal's `onEnterClickId` button, or the
  editor's accept action. Both are implemented once, in `Modal` and `AcceptOrCancelEditor`; a new modal or
  editor gets them by using those components rather than by adding its own `onKeyDown`.
- Every editable row uses "✎" (edit) and "✕" (remove) buttons. "✎" leads the row, to the left of the text it edits; "✕" floats in the row's upper-right corner. Keeping them at opposite ends means a stylus cannot hit one while reaching for the other. "✕" is the only remove glyph — never "−" or "×".
- **`Modal`** (`components/modal/`) — the one modal window in the app: a backdrop, a titled card, and a footer of actions. Every modal in the app is built from it, so none of them can answer the keyboard differently.
  - `buttons` is a `Record<ButtonId, { text, dangerous, onClick, ariaLabel?, disabled? }>`, rendered left-to-right in insertion order. `dangerous` marks a destructive action, which renders with the `--background-danger` stripes — the palette has no red to spend.
  - `onEnterClickId` names the button Enter activates. It is typed as `NoInfer<ButtonId>`, so it must be a key of `buttons` — hence `buttons` and `onEnterClickId` sit outside the props' `ReadonlyDeep<{...}>` wrapper: TypeScript cannot infer `ButtonId` through a mapped type and would widen it to `string`. Enter is left alone when the focused control wants it (a `<textarea>`, a `<button>`, a dropdown that already `preventDefault`ed picking an option) and when the named button is disabled.
  - `onClose(): boolean` runs on Escape and on a backdrop click. The owner still controls mounting; returning `false` means "not now", and focus returns to the card rather than being left on the page underneath.
  - The card carries `role="dialog"`/`aria-modal` and is focused on mount, so Escape and Enter work before the user tabs in; Tab is trapped inside the card and focus returns to the opener on close. The backdrop is `data-testid="modal-overlay"`, which is how tests exercise click-outside.
  - The overlay reserves `--keyboard-clearance` at the bottom, so a modal with a text field is not covered by the on-screen keyboard it raises.
- **`AcceptOrCancelEditor`** (`components/accept_or_cancel_editor/`) — every inline editor wraps its fields in one. Escape cancels, Enter accepts, and both `stopPropagation` once handled, so in nested editors (a `MeasurementEditor` inside an ingredient row) only the closest editor answers and its parent stays open. The wrapper element is `display: contents`, so adopting it never changes a row's layout. It hands its `cancelLabel`/`acceptLabel`/`onCancel`/`onAccept` to `EditActions` through context, so the buttons and the keys cannot drift apart. Enter is skipped for a `<textarea>`, a `<button>`, and any key a child already `preventDefault`ed.
  - `autoFocus` focuses the editor's **first field** when it opens. Set it on any editor opened by a control outside itself — every row's "✎" — which would otherwise leave focus on that button, where neither key reaches the editor. It picks the first `input`/`select`/`textarea`/`[role="combobox"]` (the last catches the PrimeReact `TreeSelect`, whose trigger is a focusable `div`) and deliberately skips buttons, since landing on "↩"/"✔︎"/"✕" would put the editor one keystroke from closing. It defers to any field carrying its own `autoFocus`.
  - Escape pressed in a field whose dropdown is open is left to that field: `Modal` and `AcceptOrCancelEditor` both skip it when the target is inside an `aria-expanded="true"` control (a `react-select` menu, a `TreeSelect` trigger) or a `.p-treeselect-panel`, via `isEscapeForOpenPopup` in `accept_or_cancel_editor/keyboard.ts` (which also holds `isEnterPassthrough`). No field has to `stopPropagation` or track its own open state. Enter needs no such care — those components `preventDefault` when they consume it.
  - `LabelEditor` takes `onCommit` and `onCancel` as a pair (or neither); only with both does it wrap itself in an `AcceptOrCancelEditor`. Pass neither (as `KitchenwareEditor` does inside a `Modal`) and its keys reach the editor or modal around it.
- **`EditActions`** (`components/edit_actions/`) — the shared "↩" / "✔︎" pair. It takes no props: the labels (the accessible names, which say what is being accepted) and handlers come from the enclosing `AcceptOrCancelEditor`, so pressing "✔︎" and pressing Enter always run the same action. It follows the fields it commits inline rather than floating to the right of the row, and its wrapper keeps the two buttons together so they wrap to the next line as one left-aligned unit when the row runs out of width. Used by every `RecipeVersionEditor` row and its section headers.
- **`EditButton`** / **`RemoveButton`** (`components/row_actions/`) — the shared "✎" and "✕" buttons. Each takes a required `label` (its accessible name) and `onClick`, so neither can render without a name. They sit at opposite ends of the row, so they are two components rather than one wrapper: `EditButton` renders inline where it is placed (rows omit it entirely while their editor is open), `RemoveButton` is absolutely positioned into the upper-right corner. Both are the same `--row-action-size` square with the glyph scaled to fill it, because a bare glyph is too small to aim at with a stylus. Rows reserve that square on both axes — `padding-right` for the corner it floats in, and a `min-height` of the square plus its offsets — so the floated "✕" can never spill onto the row below; `EditButton` uses `align-self: flex-start` so it stays level with "✕" on a row that has grown past one line.
- **`ButtonMenu`** (`components/button_menu/`) — shared split button: an optional `defaultButton` performs its action directly, and a chevron trigger (the `icon` prop, default "▾"; recipe rows on the bulk page use "☰") opens a PrimeReact popup `Menu` listing all available actions (PrimeReact `ButtonGroup` + `Menu`). When `defaultButton` is undefined only the chevron shows. The `hideDefault` prop hides the default button and folds its action to the top of the chevron menu (so only the trigger shows) — used to compact the actions column in mobile view. Used by the bulk recipe page rows, the folder "New" menus, and the version history table.
- **`useMobileView`** (`hooks/useMobileView.ts`) — returns whether the viewport is in "mobile view" (≤ `MOBILE_VIEW_MAX_WIDTH` = 600px), tracking `window.matchMedia` reactively (and defaulting to `false` where `matchMedia` is unavailable, e.g. jsdom). The 600px breakpoint is kept in sync with the `@media (max-width: 600px)` rules in page stylesheets.
- **`RecipeVersionEditor`** (`components/recipe_editor/`) — the editable body of a RecipeVersion (computed Ingredients display + recursive Instructions section editor). Shared by `RecipeEditor` and the session summary; optional `skippedIds`/`onRestoreItem`/`onDismissItem` decorate skipped items with the `--background-danger` stripes, a floating "skipped" tag, and Restore/✕ actions.
- **`InfoTip`** (`components/info_tip/`) — a "ⓘ" button that toggles a short explanation next to the field it explains. The text toggles on press rather than on hover, because a finger or capacitive stylus on the target e-ink tablet has no hover state (only the optional Wacom EMR pen does, and it is not always in use). While expanded, the toggle points at the revealed text through `aria-controls` + `aria-describedby` (both dropped while collapsed, when the element they reference does not exist). Used by the container editor's "ordered" flag.
- **Inline-edit rows** — instruction, container, and text block rows collapse to a one-line summary and open into an inline editor from the row's "✎" (the summary text itself is inert — no click-to-edit anywhere). Edits live in a local `draft` until "✔︎" (accept); "↩" reverts, or removes the row when it was added during this editing session and never accepted. A row in that unaccepted state carries `recipe-editor-item--new`, which renders its border dashed until "✔︎" commits it. `addItem` puts the new (empty) row into the section tree straight away — it is the row's _content_ that the dashed border marks as uncommitted, since none of it reaches the tree until "✔︎". A row opens straight into its editor when `isNew` (it was added in this editing session), never when the item merely looks blank, so a row accepted while still empty collapses to its summary like any other. Collapsed summaries render their head in bold — the container type ("**Bowl** — dry ingredients") and the instruction action ("**Bake** the Flour in the Oven"). Pure helpers live in `components/recipe_editor/drafts.ts`:
  - `instructionSummaryName` + `instructionSummaryDetails` and `containerDisplayName` + `containerSummaryDetails` — the collapsed one-liner, split at its bolded head so the row can render the two halves as separate elements. Nothing joins them back into a string in production; `drafts.test.ts` composes them to assert the full summaries
  - `mergeInstructionDraft` / `mergeContainerDraft` / `mergeTextBlockDraft` — field-wise merge of (snapshot at open → draft) against the live item, so untouched fields keep concurrent edits. A container's `contents` always come from the live item, because its nested ingredient rows commit immediately.
- **Write-through rows** — ingredient rows and section headers write every keystroke/selection straight into the section tree, so their "↩" restores the value the row held when its editor opened rather than reverting a draft. Nothing is withheld from a page-level save, so these rows need no `pendingEdits` entry. `revertIngredientItem` (in `drafts.ts`) restores only the fields the ingredient editor can change (`ingredient_id`, `customAmount`) and keeps the rest from the live item, matching the merge semantics of the drafted rows.
- **`pendingEdits.ts`** (`components/recipe_editor/`) — registry of rows whose inline editor holds uncommitted changes. `RecipeVersionEditor` provides it through the optional `pendingEdits` prop; every page that owns a save button creates one with `usePendingSectionEdits()` (the recipe editor page and the session summary both do). `acceptAll()`/`discardAll()` return resolutions as data (`updates` map + `removals` set) which the page applies in a single pass via `applySectionItemUpdates` / `removeSectionItemsById` — committing row by row would let one row's `onChange` clobber another's.
- **`PendingEditsDialog`** (`components/recipe_editor/`) — "Accept all changes" / "Discard all changes" / "Cancel" prompt shown when a save is attempted with rows still open.

### Dashboard (`/dashboard`, the home page)

`DashboardPage` (`pages/DashboardPage.tsx`), reached from `/` and the nav menu's "Dashboard" item. It
lists, `HISTORY_PAGE_SIZE` (10) at a time with "Show more":

- **Sessions in progress**, the user's own, most recently started first, as `ActiveSessionCard`s: recipe title
  (opens the session page in a new tab), start date, version, progress bar, percent complete and
  time left (`utils/sessionProgress.ts`, shared with the session page), and "Delete", which asks
  first. A session whose recipe or
  version was deleted cannot be resumed, so it is left out. A tab does not hear another tab's edits,
  so progress made there shows after a reload
- **Completed sessions**, the user's own, most recently completed first, as `SessionCard`s
  (`components/session_history/`): the recipe title (a link to the session page), date, total time,
  version, a 1–5 star `StarRating` (`components/star_rating/`; pressing the chosen star again clears
  it), and "Save as new version", "Save as new recipe", "Archive" and "Delete". Archived sessions are
  hidden until "Show archived", where they can be unarchived. Delete asks first. The saves ask for a
  version summary or a new recipe name in `SaveSessionDialog`, write the session's `review` (or,
  without one, the version minus the skipped items; `utils/sessionReview.ts`), and open the recipe.
  A session whose recipe was deleted can still be rated, archived and deleted
- **Recently updated recipes**, by `updated_at`, with "➕ Recipe", which opens the recipe creator

Planned: a search bar over recipes, kitchenware and folders.

### Recipe Editor

- Edit name and description
- Required `title` and version `description` fields show a `*` indicator and the shared field-error styling when empty
- Choose/create a parent folder with `RecipeFolderSelector` (`TreeSelect` + a "New subfolder" checkbox that requires a name; the editor creates the folder then selects it)
- Edit the recipe's `key:value` labels with `RecipeLabelsField` (`components/recipe_labels_field/`, built on `LabelEditor` with its `isValidNewName` option so only `key:value` names can be created, plus an `InfoTip`). Chips are sorted, which keeps a key's values together, and names are normalized (`Country: Brazil` becomes `country:brazil`). The form holds label **names**, and only once they have been edited (`form.labels` is `undefined` until then, so a save that never touched them leaves them alone and the book's labels may load after the recipe); saving turns them into recipe labels with `findOrCreateByName` (`useRecipeLabelStore`) **inside the same transaction as the recipe save**, so one Undo takes back the recipe and any label it created
- Add sections with an optional header (hidden until a `+ Add Section Header` button is clicked, which reveals and focuses the input). The header is an inline editor confirmed with ↩/✔︎, reopened from the header row's "✎", and collapses to its heading text; ↩ restores the header the section had when the editor opened, dropping it entirely when it was added in that pass
- Add/edit ingredients (with measurement editor); each ingredient row in a section shows its own measurement value next to the name (independent of the aggregate Ingredients list). A collapsed row leads with "✎" and floats "✕" in its upper-right corner; the editor drops "✎" and adds ↩/✔︎, applies name and amount changes as they are made, and reverts the whole row on ↩
- Add/edit containers (bowl, steamer, pot, foil) containing nested ingredients; the container header is an inline editor confirmed with ↩/✔︎ and collapsing to a "**Bowl** — dry ingredients (ordered)" summary (type in bold), while its nested ingredient rows stay visible and commit immediately. The header lays its labelled "Type" select, name field, and ↩/✔︎ out in a row (stacked in a column below 600px); the name field stays hidden behind a "+ Name" button until the container has one, and an `InfoTip` next to the "ordered" checkbox explains that it "Annotates that the ingredients should be added in the specified order"
- Add/edit equipment instructions (bake 20 min, sear on high, mix 20 min, etc.), with an optional description in words (a "Description" textarea; the collapsed summary shows it on its own line), also inline-edited with ↩/✔︎ and collapsing to a summary with the action in bold ("**Bake** the Flour in the Oven for 30 minutes"); each instruction picks the ingredients it acts on via `InstructionIngredientSelector` — a multi-select `TreeSelect` of the recipe's own ingredients grouped by container (containers hold only ingredients; add ingredients to a section/container to make them available)
- Saving while any row is still open for editing prompts with "Accept all changes" / "Discard all changes" / "Cancel" rather than dropping those drafts (discarding also drops rows that were added but never accepted)
- Add/edit text blocks; like the instruction and container rows they collapse to their text (or "Untitled text block" when empty), reopen from "✎", and hold their edits in a draft until ✔︎
- Add/edit sub-sections
- Attach notes to any sections or section items
- Auto-grouping ingredients (ex: group by label - solid or liquid)
- Save as a new version (the "Create new version" checkbox clears the version description and focuses it)
- With "Create new version" unchecked, "Save updates" replaces the contents of the version being edited (the one viewed at `/recipes/:recipe_id/v/:version_id`, else the latest) and keeps its `id`, `description` and `created_at` (sessions and version links point at the id); no other version changes. The editor keeps the version its sections were seeded from (`source_version`), so a version that arrives while editing is not overwritten, and "Create new version" carries that version's time fields. `saveRecipe` replaces the version with the same id; an id that is no longer stored (deleted while being edited) is put back in `created_at` order, so a caller replacing a version must pass its id. A new recipe's first save writes the form's sections into its first version (`createRecipe` takes `sections` and derives `ingredients` from them). The Dashboard's "Save as new recipe" uses the same call, passing the time fields too
- View past versions (version history); each row has a `ButtonMenu` — "Edit" is the default button (opens that version) with "Start" in the chevron menu
- The header shows the recipe title alone (no "Edit:" prefix; a new recipe shows "New Recipe" only until a title is typed), a compact "⬅︎" back button, and — when editing — a `ButtonMenu` whose default "▶ Start" button starts a session for the version being viewed (or the latest) with "Copy recipe" in the chevron menu
- Clone and rename recipe (via the header "Copy recipe" action)
- View session log
- Move to a parent group ("organize")

### Recipe Session Page (`/sessions/:session_id`)

`RecipeSessionPage` (`packages/web/src/pages/RecipeSessionPage.tsx`) renders a started session; started from the recipe editor (header + version table) or the bulk recipe page (recipe + version rows) via `useStartSession`.

**Run view** (`status: "active"`):

- Renders the version's sections in order: ingredients and instructions as checkbox rows with a Skip/Unskip toggle (an instruction's description sits on its own line under its row), containers as grouped nested ingredient lists, text blocks as plain text, sub-section headers by depth
- Checked rows disable Skip; skipped rows disable the checkbox and show a solid-black "skipped" tag with strikethrough
- Progress bar (black fill, no animation) weighted by `computeItemWeights`: each ingredient advances by the per-ingredient time; the remaining time budget (total − per-ingredient × count) is distributed across instructions in proportion to their durations (split evenly when none have durations); skipped items count as done
- Shows percent complete and approximate remaining time
- "✔︎ Complete" button at the end calls `completeSession`

**Summary view** (`status: "completed"`, also shown when revisiting an old completed session):

- Total (actual) time from `started_at` → `completed_at`
- The full `RecipeVersionEditor`, so new ingredients/sections can be added; skipped items render in place with the `--background-danger` diagonal stripes and a floating centered "skipped" tag, plus a "Restore" button (puts the item back into the version) and a "✕" button (removes the row from view) — still-skipped items are removed from any saved version by default
- "Time per ingredient" `DurationEditor` (separated from its label by a vertical rule), defaulting to the resolved config for the session's version
- "Estimated total time" range slider, clamped to a minimum of instruction durations + per-ingredient time × ingredient count over the _kept_ items (recomputed on restore/dismiss and per-ingredient time changes)
- A "Done" button stores the review on the session and returns to the Dashboard, which is where it
  is saved as a version or a new recipe. The page saves nothing to the recipe. Reopening the session
  shows the stored review
- "Done" owns a `usePendingSectionEdits()` registry like the recipe editor page, so it shows
  `PendingEditsDialog` when a row is still open rather than dropping that draft

### Active Session View (planned — extends the Recipe Session Page)

- Ingredients and containers as checkboxes (nested for containers)
- Checking a container does not auto-check its contents
- "±" button per ingredient opens the measurement value editor:
  - After any button press, replaced by a visual slider with "-"/"+" buttons
  - "✔︎" to accept, "Rescale" to open bulk rescale interface with current one-off adjustments
- Attach notes to ingredients, containers, or sections
- Marks session complete

### Bulk Rescale Interface

- "Rescale multiplier" input (uses measurement editor component)
- "Include one-off adjustments" checkbox (unchecked by default; when checked, resets one-offs to `original × multiplier`)
- Can open with pre-filled one-off adjustments
- "Rescale to adjusted amount" button per ingredient (sets multiplier to ratio of one-off ÷ original)
- Additional one-off adjustment inputs (reuses active session one-off component)

### Edit Past Session

- 5-star (0–10) rating
- Attach notes
- Update existing recipe with a new version using session measurements
- Clone and name a new recipe from the session

### Measurement Value Editor (shared component)

1. Display: `${integer}<sup>${num}</sup>⁄<sub>${denom}</sub>`
2. Radio buttons: ➗ / × / − / + (opens one of 4 button rows):
   - ➗2, ➗3, ➗5
   - ×2, ×3, ×5
   - −1, −½, −⅓, −⅕, −⅛
   - +⅛, +⅕, +⅓, +½, +1
3. "↩" — resets to value before editor opened
4. "✔︎" — accepts value; if a measurement unit, converts to largest evenly-dividing unit

- Unit selector: radio/select for all units of the same measurement type

### Bulk Ingredient Editor

- Search/filter by label, default measurement type, or parent type
- Multi-select checkboxes
- **Inline parent editor:** tapping a row's Parent cell opens an `IngredientSelector` with `autoOpen`, which focuses it and opens its list, so one tap reaches the list (like the Labels cell) and Escape and Enter reach the editor. The first Escape closes the list, the second cancels the editor. `autoOpen` waits one render before calling the `TreeSelect`'s `show()`: PrimeReact's portal mounts the panel only in the render after its own mount, and a panel opened earlier skips the enter transition that positions it, so it would drop to the foot of the page. The panel carries `tree-select-panel` (the shared theme) and `ingredient-selector-panel`. Component tests share the `TreeSelect` stand-in in `ingredients_table/__tests__/mockTreeSelect.tsx`
- Bulk actions bar (shown when rows are selected): a `.ingredients-table-bulk-header` block with the "{count} selected" text and a right-floated "Clear" button, then one `.ingredients-table-bulk-action` per action, each captioned by a visible `.ingredients-table-bulk-label` ("Labels to add", "Labels to remove", "Set default measurement", "Set parent"):
  - The "Labels to add" / "Labels to remove" editors are folded up by default; a solid-triangle toggle (`.ingredients-table-bulk-fold-toggle`, "▼"/"▲") in its own button (right-floated on the label's row via `.ingredients-table-bulk-fold-head`) expands them, a `.ingredients-table-bulk-fold-count` badge shows pending labels while folded, and the label editor renders only while expanded (no in-field placeholder)
  - "Set parent" is a single editor (`IngredientSelector` + ↩/✔︎ `.ingredients-table-cancel-btn`/`.ingredients-table-confirm-btn`) matching the other IngredientTable editors: ✔︎ applies the selected parent to all selected rows, or clears it when "— None —" is selected
  - In mobile view the "Set default measurement" and "Set parent" actions (`.ingredients-table-bulk-action--inline`) stay laid out horizontally (label + editor + ↩/✔︎ on one row; the measurement wraps once its editor opens), overriding the default vertical stacking of `.ingredients-table-bulk-action`
  - The `LabelEditor`'s selected-labels view (`.label-editor__value-container`) and ↩/✔︎ buttons (`.ingredients-table-label-edit-buttons`) are laid out as a **row** from 1000px down to 400px and stacked into a **column** below 400px. This uses a specificity ladder rather than `!important` (see `LabelEditor.css`): the ≤1000px rule is qualified by `.ingredients-table-label-editor` (specificity 0,2,0, above react-select's single-class styles) so it needs no `!important`, and the <400px rule doubles the class (0,3,0) to override it — the `!important` there previously blocked any narrower override
  - `LabelEditor` passes `classNamePrefix="label-editor"` to react-select, so every `.label-editor__*` rule depends on that string — keep the two in step when renaming. Its focus ring is black (no blue), the focused option is grey, and in mobile view (≤ 600px) the clear/dropdown indicators shrink and the ↩/✔︎ pair is right-aligned under the field, with the menu pushed down one button row so it opens below them rather than under them
- "Add new ingredient" form
- **Delete:** a "Delete" button in the bulk-action header (shown when `onDelete` is passed) opens a `Modal` confirmation — the _same_ shape as the label and recipe delete confirmations (Enter cancels, "✔︎ Delete" is `dangerous`, focus returns to the button on cancel). It lists the recipes that use the selected ingredients (`recipesUsing`, from `findRecipesUsingIngredients`, which counts **every version**, not just the latest) and says how many ingredients nested under them move up. `deleteIngredients(doc, ids)` (`packages/shared/src/yjs/ingredientStore.ts`) is one transaction, so one Undo restores everything; a surviving child of a deleted ingredient moves up to its nearest surviving ancestor (or becomes a root). **Recipes are not rewritten:** their references to a deleted ingredient are left as they are and tolerated as missing (as export already does), so Undo is the way back. Ticking a parent ticks its descendants too, so children are only left behind when a label filter hides them
- **Import:** an "Import" button beside "Export all" opens `ImportModal` for ingredients (see Import)
- **Export:** an "Export all" button beside "New ingredient", and an "Export" button in the bulk-action header that exports the selected rows (see Export); both show an `ExportNotice` below the actions
- "Refresh filter" link when changes invalidate the current filter
- **Depth lines (all viewport sizes)**: the Name column's per-level horizontal indentation is replaced by a fixed sub-16px depth-lines column (`.ingredients-table-depth`, rendered by the `DepthLines` component) that draws one vertical line (`.ingredients-table-depth-line`) per nesting level. PrimeReact's toggler indentation is zeroed; the lines are absolutely anchored to the name `<td>` (`top`/`bottom: 0`) so they fill the full row height regardless of text wrapping, and sit to the left of the checkbox via `padding-left` on the first body cell. Roots render zero lines but still reserve the column so the checkbox stays aligned
- **Mobile view** (≤ 600px, via `@media (max-width: 600px)` in `IngredientsTable.css`): table header text wraps, inline-edit accept/cancel buttons stack below their field, and the bulk edit fields stack vertically
- **Narrow view** (< 450px, via `@media (max-width: 449.98px)`): the Default Value and Parent columns are hidden (their header, filter-row, and body cells all carry the column's `ingredients-table-col--measurement` / `ingredients-table-col--parent` class); those values are edited through the bulk-action bar instead, while the Name and Labels columns stay inline-editable

### Recipe Group Editor (Directory View)

- Breadcrumb navigation back to root
- Recursive filter by name (shows full parent-chain to matches)
- Add tags to current group or to recipes/subgroups
- Sort by last modified, date created, or alphabetical
- Manual drag-and-drop reorder
- Per-item buttons: edit recipe, expand versions, expand subgroup
- **Expand/collapse state**: the tree starts **fully expanded** — the virtual root, every folder, and every recipe's versions. Collapsing a row persists to this device via `useLocalViewState` under `BULK_RECIPE_VIEW_KEY` (`"chefe_bulk_recipe_view"`), so the same rows are open on the next page load. `BulkRecipeViewState` stores the _collapsed_ ids (`root_collapsed`, `collapsed_folder_ids`, `collapsed_recipe_ids`) so anything created later starts expanded; `buildRows` and the row renderers therefore test `!collapsed.has(id)`. Ids of deleted folders/recipes linger harmlessly in the lists and simply never match
- **Collapse / expand all below:** the virtual root's and every folder's Name cell ends with an `ExpandCollapseAllButton` (`components/expand_collapse_all_button/`), floated right (`margin-left: auto`) in the row's flex layout. It and the row's ▼/▶ toggle (`.bulk-recipe-editor-expand-btn`) are the same `--tree-toggle-size` square (`1.5rem`, in `global.css`) — smaller than `--row-action-size`, since they sit inline in the name, but large enough for a stylus; it is hidden while that row's name is being edited. Its icon is two stroked carets (SVG, so it stays solid black): pointing **toward** each other when pressing collapses everything below, **away** from each other when it expands. `expandCollapseAllAction(viewState, parentId, flatFolders, recipes)` (`bulkRecipeViewState.ts`, `parentId` `undefined` for the root) picks which: `"collapse_all"` while the row is open and any subfolder (or recipe that has versions) below it is open, `"expand_all"` when the row itself is collapsed or everything below already is, and `undefined` (no icon) when there is nothing below to toggle. Pressing runs `collapseAllBelow` or `expandAllBelow`: collapse adds every subfolder at any depth and every recipe in or beneath the row to the collapsed lists (the pressed row stays open, and what was already collapsed stays collapsed); expand removes them, and also expands the pressed row (the root too, for the root) so that something visible changes. Rows outside the pressed one are never touched, and it persists like any other collapse. These actions are not in the folder `ButtonMenu`s
- **Delete:** the bulk bar's "Delete" removes the ticked recipes, any ticked versions **and any ticked folders**, behind one `Modal` confirmation. Every version row has a checkbox (`Select version <description> of <title>`); a version of a ticked recipe shows ticked and disabled, because it goes with the recipe, so only versions of unticked recipes are deleted on their own (`selectedVersionRefs`). The bar's counts, the button's label and the dialog title follow the selection ("Delete 1 recipe and 2 versions?"); Export and Merge stay recipe-only and hide when only versions are ticked. Deleting every version of a recipe is allowed (the recipe stays, with none, and can be saved onto): the dialog lists those recipes first. `deleteRecipeVersions(doc, refs)` (`packages/shared/src/yjs/recipeStore.ts`) stamps `updated_at` on each recipe that loses a version, skips refs that no longer exist, and `useRecipeStore().removeRecipesAndVersions` runs both deletions in one transaction, so one Undo restores them. Sessions that ran a deleted version are kept (they are run-state, not part of the book's history). **Folders:** every folder row has a checkbox (`Select folder <name>`; the virtual root has none) and the bar counts "N folders selected". The folder half of the dialog is `FolderDeleteChoices` (`components/folder_delete_choices/`): with nothing inside it just says the folder is empty (or, when everything inside is ticked too, that it will be deleted with it); otherwise a radio choice between **moving** what is inside (subfolders and recipes) to a new parent — a `<select>` defaulting to each folder's own parent, plus "Recipes (top level)" and every folder that is not being deleted or beneath one that is — or **deleting everything inside**, which lists the recipes that go. Recipes ticked on their own are deleted first and left out of the folder counts. `deleteRecipeFolders(doc, ids, contents)` (`packages/shared/src/yjs/recipeFolderDeletion.ts`; `FolderContents` is `{ kind: "move", to: parent | root | folder } | { kind: "delete" }`) does the work in one transaction, and the page wraps the recipe/version and folder deletes in one `doc.transact`, so one Undo restores all of it. Moving never rewrites a recipe's other fields (not even `updated_at`); a destination that is deleted, missing, or beneath a deleted folder (a surviving subfolder is itself moving, so it would loop) falls back to "own parent", which is the nearest ancestor not being deleted. Without this the contents would vanish from the page, which only shows a recipe under the folder named by its `parent_folder_id`
- **Select all children:** while any ticked folder holds something unticked, the bulk bar shows "Select all children" (beside "Clear"), which ticks every subfolder (at any depth) and recipe inside all the ticked folders, including rows hidden by a collapse (but not rows the filter hides). It only adds to the selection, and does not change what is expanded
- **Root checkbox:** the virtual "Recipes" row has a checkbox (`Select Recipes folder`), a placeholder for the whole book. Ticking it selects nothing by itself and is not something to delete, move or export: it opens the bulk bar with only "Clear" and "Select all children", which then ticks every folder and recipe in the book (top level included). Delete, Move, Export and the counts appear once something real is ticked. "Clear" unticks it
- **Filter bar:** `BulkRecipeFilterBar` (`components/bulk_recipe_filter_bar/`) sits above the bulk bar. Its state is the page's `useState` (not stored; it resets with the page). The logic is pure and lives beside it in `bulkRecipeFilter.ts` (`filterRecipes`, `pruneFolderTree`):
  - **Name or comment** text: every word (case, accents and spacing ignored, parts of words count) must be in the recipe's title, subtitle or the version's comment (its description). A recipe whose name has all the words shows all its versions; otherwise only the versions whose comment completes the match
  - **Ingredients** (`MultiSelectFilter`, listing ingredient names; ingredients sharing a name are picked together) with "Any" / "All" buttons (disabled until one is picked). A version matches by every ingredient it refers to (`versionIngredientIds`: its list, its section rows and the ingredients its steps act on), by id, so a child ingredient does not count as its parent. A recipe with no versions cannot match an ingredient
  - A recipe shows when any of its versions does, and then lists only the matching versions. A folder shows when a shown recipe is in it or beneath it (folder names are not searched). Collapsed rows stay collapsed. An ingredient deleted since it was picked is ignored. The bar shows "N of M recipes shown" and "Clear filter"
  - The header's select-all checkbox and "Select all children" take only what the filter shows; what it hides is never ticked
- **Move:** the bulk bar's "Move" (shown when recipes or folders are ticked; ticked versions are ignored) opens `MoveDialog` (`components/move_dialog/`). Step one picks the destination with `RecipeFolderSelector` (`rootLabel="Recipes (top level)"`), which never offers a ticked folder or anything inside one. Step two appears only when a folder would move without all of its contents (`findIncompleteFolders`: any unticked subfolder or recipe at any depth) and offers **Move all orphaned children to their parent folder** (default) or **Clone the folder structure and leave unselected children where they are**. `moveRecipesAndFolders(doc, selection, orphans)` (`packages/shared/src/yjs/recipeFolderMove.ts`) is one transaction, so one Undo takes it back, and changes only `parent_folder_id` on what moves. Ids the book no longer has are skipped with a `console.warn` (a wholly stale selection writes nothing). A destination that is deleted, or moved into a ticked folder, while the dialog is open disables Move, says so, and returns to step one. A ticked item inside a ticked folder travels with its nearest ticked folder; any other ticked item goes to the destination. A ticked folder already in the destination stays put with everything in it. With `move_to_parent`, unticked direct children of a moving folder go to the nearest ancestor that is not moving. With `clone_folders`, an incomplete folder stays and a clone (new id, same name, tags and sort order, no `manual_order`) is made at the destination, as are the unticked folders on the way down to a ticked item
- **Recipe labels panel:** `RecipeLabelTable` (`components/recipe_label_table/`) sits between the header and the bulk bar: a collapsed-by-default "Recipe labels" toggle with the label count, which opens a table of every `key:value` label with the number of recipes carrying it (counted once per recipe). It renders nothing while the book has no recipe labels. Ticking labels shows its own bulk bar (`Recipe label bulk actions`: Clear, "N selected", **Delete**); Delete opens a `Modal` confirmation naming the recipes that will lose them (each once) and calls `onDelete`, which the page wires to `useRecipeLabelStore().deleteRecipeLabels` — it deletes the labels and takes them off every recipe in one transaction, so one Undo restores both. A ticked label that disappears from the book (another device, an Undo) drops out of the selection by itself. Kitchenware labels have their own `LabelTable` on the ingredients page; the two vocabularies never mix
- **Import:** a "↳ Import" button to the left of "➕ Recipe" in the header opens `ImportModal` for recipes (see Import)
- **Export:** the bulk bar's "Export" button exports the selected recipes with the ingredients they need (see Export); selecting is recipes-only, and the bar shows an `ExportNotice` afterwards
- Recipe and version rows use a `ButtonMenu` — "▶ Start" is the default button (latest version on recipe rows, that version on version rows) with Start/Edit in the chevron menu
- Folder rows (and the virtual root) use a `ButtonMenu` — "New Recipe" is the default button with New Recipe / New Folder in the chevron menu
- **Mobile view** (`useMobileView`, ≤ 600px): the Created/Updated date columns are hidden via a `@media (max-width: 600px)` rule (leaving only Select, Name, and Actions), and every row's actions `ButtonMenu` sets `hideDefault` so only the trigger shows (its default action moves into the menu)

### Recipe Creator (`/recipes/new`)

`RecipeCreatorPage` (`pages/RecipeCreatorPage.tsx`) is where every "New Recipe" button leads (the
Dashboard's, and the bulk recipe page's header, root and folder rows), before the recipe editor:

- **From a web page:** `WebRecipeForm`, which the recipe import dialog also has. The app reads the
  address itself, with no linked server (see Recipes from Web Pages), and the recipe goes through
  `ImportModal` (`start`), where Server AI can be turned on and everything is reviewed. Nothing is
  written before Import. "Stop" or leaving the page ends the request. Afterwards "Open the recipe"
  goes to its editor
- **From scratch:** "Blank recipe" opens the empty `RecipeEditor` at `/recipes/new/blank`
- The folder a recipe was started from travels as `location.state.parentFolderId`
  (`parentFolderIdOf` in `routes/newRecipeState.ts`) and is the destination in both cases

### Top Nav Bar

- "↩ Undo" and "↪ Redo" at the left of the header, the book name in the middle, and at the right the "☰" hamburger menu (to navigate between pages) followed by the user menu
- "Switch Books" menu item (in the "☰" dropdown, under Recipes and Ingredients): leaves the open book for the book picker; the device's books are listed beneath it as indented items (the open one marked "✔︎"), and choosing one opens it directly (see Books on This Device). Where the device can hover (`@media (hover: hover)`: a mouse, or the Wacom EMR pen) the books fly out to the left of the item (the "☰" menu sits at the right of the header, to the left of the user menu, and its dropdown opens leftwards from the right edge), top-aligned with it, on hover or keyboard focus, and the item shows a "◂" to say so; where it cannot (touch, or mobile view), the list stays open beneath it with a vertical grey bar down its left edge to indent the rows, so no book is reachable only by hovering
- **Menu look** (`NavMenu.css`, `UserMenu.css`): where the device can hover, every menu row goes grey (`--color-checked`, dithered on the tablet, text kept black) on hover or keyboard focus, and "Switch Books" stays grey while one of its books is hovered. An open menu draws a box around its "☰" / user-name button with no bottom edge, joined to the dropdown: the button always has a (transparent while closed) border so opening never moves the header, the open box swaps its bottom border for padding, and the dropdown rises one border-width so its top edge is hidden under the button (which sits above it with a white background), so the button's sides run straight into the dropdown's right border. The user dropdown is at least as wide as its button so the two right edges always meet
- "Book Settings" menu item (between Ingredients and Switch Books): opens `/settings` (see Books on This Device)
- The user menu holds "Profile settings", "Servers" (see Servers Menu and Page) and "Switch user"
- "↩ Undo" button: undoes the last edit to the open book (see Undo); when there is nothing to undo it reads "✕ Undo" and is disabled, with a grey (dithered) background and the text kept full black
- "↪ Redo" button, beside Undo: redoes the last undone step (see Undo); it reads "✕ Redo" and is disabled, styled like Undo, when there is nothing to redo, and the keyboard shortcuts listed under Undo do the same

## Design System

- **Aesthetic:** 2D wireframe, monospace font for input values, handwritten font for rendered output, black & white e-ink with white background, optimized for 1404 x 1872 pixel screen
- **Interactions:** Optimized for touch / click, but also supports 468px onboard keyboard at the bottom
- **Hover:** The optional Wacom EMR pen reports hover on the PineNote (as does a mouse), so `:hover` styling and hover-revealed UI (such as the nav menu's book flyout) are fine as an enhancement. Put it behind `@media (hover: hover)` and never make it the only way to reach something — touch and a capacitive stylus have no hover, so provide a tap path or an always-visible fallback
- **Layout:** Responsive — no horizontal scrolling; maximize horizontal space at all screen sizes
- **Keyboard clearance:** Every page reserves blank space at the bottom for the on-screen keyboard via `global.css` — the `--keyboard-clearance: 468px` token plus `--spacing-lg`, applied to `.app > main` (all authenticated routes) and `main.select-user-page` / `main.select-book-page` (the user and book pickers, outside the shell)
- **Tap targets:** The `--row-action-size: 2rem` token in `global.css` is the square every per-row "✎"/"✕" occupies. It is `rem` rather than `em` on purpose: `rem` tracks the root `clamp(14px, 2vw, 18px)` so the control still scales with the viewport, while staying the same square whatever font size its row uses — which lets a row reserve exactly that much space for the button floating in its corner
- **Mobile focus-zoom:** A `@media (max-width: 600px)` rule in `global.css` forces every focusable text input/textarea/select to `font-size: 16px !important`, preventing mobile browsers (notably iOS Safari) from auto-zooming on focus (they zoom whenever the focused control is below 16px). Excludes checkboxes/radios. Breakpoint matches `MOBILE_VIEW_MAX_WIDTH` in `useMobileView.ts`.
- **Styling:** CSS-only (no JS layout), `vw` units for widths (except relative font sizes use `em`)
- **Colors:** Text is only full black or white (no grey); `--color-muted` resolves to black. Placeholder text is avoided; any remaining placeholder/empty-state label renders full black (`::placeholder`, `.tree-select .p-treeselect-label.p-placeholder`)
- **Checkboxes:** Single source of truth in `global.css` — native `input[type="checkbox"]` (square, `accent-color` black, width reset from the global `input` rule) and the PrimeReact `.p-checkbox-box` (white box, solid-black with white check when its `.p-checkbox` wrapper gains `.p-highlight`). Shared by TreeSelect/TreeTable checkbox selection.
- **Fractions:** Always simplified; displayed as integer + proper fraction superscript/subscript
- **Form validation:** Reusable classes in `global.css` — `.field-required` (the `*` label indicator), `.field-input--error` (heavy black outline, not a red border), and `.field-error` (italic text prefixed with a `⚠` glyph). Shared across all forms.

## Testing Architecture

- **Unit tests:** Vitest — all models, operations, and utility functions
- **Component tests:** Vitest + React Testing Library — all view components
- **End-to-end tests:** Playwright - browser-dependent interaction testing and defect detection
- **Typecheck:** `tsc --noEmit`
- **Lint:** ESLint + Prettier

### Mocking constructors

A `vi.fn` that the code under test calls with `new` must be given a `function`, not an arrow (`vi.fn(function () { return { ... }; })`); Vitest cannot construct an arrow.

### Flushing async state updates inside `act(...)`

Doc-backed hooks/components (e.g. `useIngredientStore`, `useContainerStore`) schedule
state updates from promise callbacks that resolve **after** a synchronous test body
returns — the `whenSynced.then(() => setState(...))` re-read and any async seeding or
migration chain. When those `setState` calls land outside `act(...)`, React logs:

```
An update to <Component> inside a test was not wrapped in act(...).
```

To prevent this, every test that renders a doc-backed hook/component must flush those
pending updates inside `act(...)` before the test ends:

- **Synchronous, assertion-only tests** (no `await userEvent` / `findBy*`): make the test
  `async` and call `await flushAsyncEffects()` (from `src/testUtils.ts`) immediately after
  rendering — or render through an async helper that awaits it (see the `renderStore`
  helpers in the store tests).
- **Tests that already `await` an interaction** (`userEvent`, `findBy*`) flush implicitly,
  because those helpers run inside `act(...)`; no extra flush is needed.
- **External Yjs mutations made mid-test** (e.g. `deleteRecipe(doc, id)` to simulate a
  concurrent edit) fire store observers synchronously, so wrap the mutation itself in
  `act(() => ...)`.

`flushAsyncEffects()` awaits a `setTimeout(0)` macrotask inside `act(...)`, which fully
settles multi-step promise chains (`await whenSynced` → `await fetch` → `await text`).

### Naming Conventions

| Category                                       | Convention                    | Examples                                                    |
| ---------------------------------------------- | ----------------------------- | ----------------------------------------------------------- |
| Components, classes, enums                     | TitleCase                     | `RecipeEditorPage`, `SectionItem`, `SortOrder`              |
| Component file names                           | TitleCase                     | `RecipeEditorPage.ts`                                       |
| File names (non-component)                     | camelCase                     | `useRecipeStore.ts`                                         |
| Functions (hooks, handlers, utilities)         | camelCase                     | `useRecipeStore`, `handleSave`, `buildFolderTree`           |
| React component props                          | camelCase                     | `onChange`, `onSave`, `onCancel`, `initiallyOpen`           |
| Local variables                                | camelCase                     | `currentValue`, `filteredItems`                             |
| Constants, environment variable / config names | CONSTANT_CASE                 | `DEFAULT_MEASUREMENT_BY_TYPE`, `PORT`                       |
| Object / interface fields (Yjs-backed)         | snake_case                    | `recipe_id`, `created_at`, `parent_folder_id`               |
| Yjs map keys                                   | snake_case                    | `"recipe_folders"`, `recipe_store.ts`                       |
| String discriminator values (enum)             | snake_case                    | `"measurement_type"`, `"ingredient_item"`, `"volume"`       |
| CSS classes (unless defined by 3rd party)      | kebab-case                    | `.recipe-editor-title`, `label-editor__multi-value__remove` |
| CSS file names                                 | TitleCase (matches component) | `DurationEditor.css` for `DurationEditor.tsx`               |

## graphify

This project has a knowledge graph at graphify-out/ with god nodes, community structure, and cross-file relationships.

Rules:

- For codebase questions, first run `graphify query "<question>"` when graphify-out/graph.json exists. Use `graphify path "<A>" "<B>"` for relationships and `graphify explain "<concept>"` for focused concepts. These return a scoped subgraph, usually much smaller than GRAPH_REPORT.md or raw grep output.
- If graphify-out/wiki/index.md exists, use it for broad navigation instead of raw source browsing.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review or when query/path/explain do not surface enough context.
- After modifying code, run `graphify update .` to keep the graph current (AST-only, no API cost).
