# Deploying to Netlify

The runbook for running the sync server without a long-lived process. The design and its open
questions are in [serverless-plan.md](serverless-plan.md).

**First deployed in December 2026, to a test pair of sites**, with a Neon database and an AI worker
behind Tailscale Funnel: linking with a passkey, licensing and AI imports worked. Parts of the
[checklist](#first-deploy) have not been tried. Work through it on a test site before pointing anyone
at a new server.

## The two sites

| Site    | Config                         | Serves                                                                              |
| ------- | ------------------------------ | ----------------------------------------------------------------------------------- |
| app     | `netlify.toml`                 | The web app; with `CHEFE_BACKEND=on`, the server too, on the same address           |
| console | `netlify/console/netlify.toml` | The admin console, on an address of its own (it uses root paths and its own cookie) |

The app site behaves as it did before this file existed until `CHEFE_BACKEND=on` is set.

**Before merging `netlify.toml` to the branch the app site deploys:** the file overrides the build
command and publish folder in Netlify's UI. The **base directory** must be empty (the repository's
root), since the paths in the file are relative to it. A **package directory** of `packages/web` is
fine: there is no `netlify.toml` in it, so Netlify reads the one at the root (checked with
Netlify's config resolver, not yet by a Netlify build).

## What runs where

| Path                                                          | Runs as                    |
| ------------------------------------------------------------- | -------------------------- |
| `/sync`, `/books`, `/books/*`                                 | Edge Function `sync`       |
| `/auth/*`, `/oauth/*`, `/users*`, `/server-user*`, `/ai*`     | Function `api`             |
| `/recipes/extract`, `/.well-known/*`, `GET /books/:id/access` | Function `api`             |
| `@hourly`                                                     | Scheduled function `sweep` |
| everything else                                               | The web app (`_redirects`) |

A function answers before the site's pages do, so no function path may be one of the web app's
pages; `netlify/__tests__/functions.test.ts` checks it.

The build (`packages/server/src/netlify/build.ts`) bundles each function into one file under
`packages/server/dist/netlify/<site>/`. Netlify's bundler cannot take the sources as they are: it
writes the compiled files of the workspace packages over one another.

## Variables

Set them in the site's **Environment variables**. A function never sees what `netlify.toml`
declares. Scope them to **Builds and Functions** (and Edge Functions), and give the secrets
(`DATABASE_URL`, `NETLIFY_BLOBS_TOKEN`) only to the production context.

### App site

| Variable                 | Needed | Value                                                                                                                     |
| ------------------------ | ------ | ------------------------------------------------------------------------------------------------------------------------- |
| `CHEFE_BACKEND`          | yes    | `on`. Without it the site is the web app alone                                                                            |
| `STORAGE_ENGINE`         | yes    | `netlify-blobs`                                                                                                           |
| `NETLIFY_PROJECT_ID`     | yes    | This site's ID (Site configuration, "Site ID")                                                                            |
| `DATABASE_URL`           | yes    | `postgres://…` or `postgresql://…`, Postgres 15 or later: the **pooled** address alone, without `psql` or quotes          |
| `PUBLIC_URL`             | yes    | The site's address, such as `https://recipes.example.com`. Never change it once in use                                    |
| `CORS_ORIGINS`           | yes    | The same address                                                                                                          |
| `WEBAUTHN_RP_ID`         | yes    | Its domain, such as `recipes.example.com`. Passkeys are bound to it                                                       |
| `AI_ENGINE`              | yes    | `workers` (see [ai-worker.md](ai-worker.md)) or `none`. The default, `ollama`, needs an `OLLAMA_URL` a function can reach |
| `OLLAMA_MODEL`           | no     | With `workers`, the model workers must serve (`gemma4`)                                                                   |
| `VITE_SERVER_URL`        | no     | The same address, so the app's "link a server" form starts with it                                                        |
| `CHEFE_SYNC`             | no     | `function` moves `/sync` and `/books` off the edge                                                                        |
| `CHEFE_BACKEND_PREVIEWS` | no     | `on` gives previews and branch deploys a server too. Read the warning below first                                         |
| `SERVER_TIMING`          | no     | `1` adds `Server-Timing` to the edge's answers, to measure a preview                                                      |

Token lifetimes, `WEBAUTHN_RP_NAME`, `COOKIE_SAME_SITE` and the license settings have working
defaults; [`ServerConfig`](../packages/server/src/config.ts) lists them all. A production or
preview build with a server fails if a setting marked "yes" is missing or wrong (except
`AI_ENGINE`), so what is live stays live.

`PUBLIC_URL` and `WEBAUTHN_RP_ID` name one address. A passkey made at `*.netlify.app` does not work
on a custom domain added later, so settle the domain first.

### Console site

The app site's `STORAGE_ENGINE`, `NETLIFY_PROJECT_ID` (**the app site's** ID, not this one's),
`DATABASE_URL`, `PUBLIC_URL` and `CORS_ORIGINS`, and:

| Variable              | Value                                                                               |
| --------------------- | ----------------------------------------------------------------------------------- |
| `ADMIN_PUBLIC_URL`    | The console's own address. Changes are accepted from this origin alone              |
| `NETLIFY_BLOBS_TOKEN` | A Netlify access token that can read and write the app site's Blobs. Keep it secret |

The token is a **personal access token**, which can do anything its account can. Make it from an
account that has nothing but these two sites if you can.

## What it costs to run

Netlify's limits are per account, shared by all its sites, so a server here can use up what your
other sites need. Check which plan you are on: the older free plan limits function calls and
function hours; the newer one spends credits on function time, requests and **each production
deploy**, and pauses every site when they run out.

| What                          | A month, roughly                                                  |
| ----------------------------- | ----------------------------------------------------------------- |
| The hourly sweep              | 720 function calls                                                |
| An idle AI worker, **nudged** | 720 function calls                                                |
| An idle AI worker, polling    | 650,000 function calls and 720 function-hours, beyond a free plan |

**Give every AI worker a nudge address** ([ai-worker.md](ai-worker.md#idle-workers-and-the-nudge)).
A worker without one sends a heartbeat every 5 s, and its wait for work keeps a function running
the whole time: then start it only while you want AI.

While a request is being answered, the app asks for it every second, and a nudged worker claims and
heartbeats as a polling one does: that is paid for only when someone uses AI.

The database is woken by the hourly sweep, by the hourly check-in of each nudged worker, and when
someone uses the server. An idle polling worker keeps it awake all month, which is more than some
free plans give (Neon's free 100 CU-hours are about 400 hours of its smallest size).

## Previews and branch deploys

Netlify Blobs are shared by every deploy of a site, so a preview with a server would read and
write production's accounts and books, and usually its database. For that reason a preview or
branch build gets **no functions** unless `CHEFE_BACKEND_PREVIEWS=on`, and **never migrates**. To
try the server before production, use a second app site with its own database.

The `Web Preview` job in GitHub Actions publishes the web app only, and is unchanged.

## Database migrations

A production build of the app site runs `migrate` after everything is bundled. Functions never
migrate. A failed migration fails the deploy. The migrations so far only add to the schema, so the
functions still live keep working while a deploy is finishing. Rolling a deploy back does not roll
the database back.

## First deploy

1. Make the Postgres database. Copy its pooled connection string.
2. On the app site, check the base directory is empty (a package directory of `packages/web` is
   fine), and set the variables above. To try the server first, make a **new project** for it, not
   a branch of the live one (see [Previews](#previews-and-branch-deploys)).
3. Deploy. A changed variable takes effect only at the next deploy (**Deploys, Trigger deploy**).
   The log should say `Building the app site's functions (a production build)` and then
   `Migrated: …`.
4. Make the second site from the same repository. The import form has no package directory field:
   leave the build command, publish and functions directories empty, create the site, then set
   **Package directory** to `netlify/console` under its build settings and deploy again. Set its
   variables. Make the token under **User settings, Applications, Personal access tokens**, with an
   expiry date; the console stops working when it expires.
5. Make the first admin from your laptop, against the hosted data. This asks for the two secrets
   without putting them in your shell history (zsh):

   ```bash
   (read -rs "db?Database address: "; echo; read -rs "tok?Netlify token: "; echo; DATABASE_URL="$db" NETLIFY_BLOBS_TOKEN="$tok" STORAGE_ENGINE=netlify-blobs NETLIFY_PROJECT_ID=<app site ID> ADMIN_PUBLIC_URL=https://<console> npm run admin:setup)
   ```

6. In the console, add an AI worker, and start it next to your model
   ([ai-worker.md](ai-worker.md)) with `WORKER_SERVER_URL` set to the app's address. Give it a
   [nudge address](ai-worker.md#idle-workers-and-the-nudge), so it costs nothing while idle.

Then check (ticked: seen working on Netlify):

- [x] `https://<app>/.well-known/oauth-authorization-server` answers JSON.
- [x] Reloading a recipe's page shows the app, not a 404.
- [ ] Link a server from the app with a new passkey, then sign in on a second browser.
- [ ] Put a book on the server and sync it between the two. If the edge function fails or runs
      over its 50 ms of CPU on large books (function logs, `SERVER_TIMING=1`), set
      `CHEFE_SYNC=function` and redeploy.
- [ ] `GET /books/:id/access` lists members (it is the one `/books` path the `api` function takes).
- [ ] Sign in to the console and see that its pages are styled. Failed logins lock by username
      (5) and by address (20): from two networks, check one address does not lock out the other.
- [x] The hourly `sweep` function runs (Functions, logs).
- [ ] With the nudged worker idle, the `api` function's log stays quiet. Then organize ingredients:
      the request reaches the worker, and the console shows it as idle again afterwards.
- [ ] Stop the worker and ask again: the app says no worker is running within a few seconds.
- [ ] Pause and stop a running AI job from the console.

## Logs

From the repository's folder, with the site's ID:

```bash
NETLIFY_SITE_ID=<site ID> netlify logs --follow --filter @recipe-book/web
```

It shows the functions and the edge function. Until email is sent some other way, the code that
verifies a contact is in these logs (`Verification code for …`, good for 10 minutes). The database
library warns about `sslmode=require`; ending `DATABASE_URL` with `sslmode=verify-full` instead
keeps the same check without the warning.

## Going back

- **To the web app alone:** unset `CHEFE_BACKEND` and redeploy. Books stay on each device; data on
  the server stays in Blobs and Postgres.
- **A bad deploy:** publish an earlier one in Netlify. The database keeps the newer schema, which
  older functions can use.

## Locally

`npm run server` and `npm run web` are still how to develop; they need no Netlify. To see what a
deploy would bundle:

```bash
CHEFE_BACKEND=on STORAGE_ENGINE=netlify-blobs NETLIFY_PROJECT_ID=try DATABASE_URL=postgres://localhost/try node packages/server/src/scripts/buildNetlify.ts app
```

`netlify dev` has not been tried with these functions.
