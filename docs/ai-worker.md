# AI worker

An AI worker is a small program that runs next to an [Ollama](https://ollama.com) and pulls AI
requests from a sync server's queue (`docs/serverless-plan.md`, PRs 9 to 12 and 14). The model stays on
your own machine; the server (which may be serverless and far away) never needs to reach it. The
worker dials out, so it works behind a router with no open port. To cost the server nothing while
there is no work, it can also be given an address to be [nudged](#idle-workers-and-the-nudge) at.

**Turn it on** with `AI_ENGINE=workers` on the server. Then `POST /ai/organize-ingredients` and
`/interpret-instructions` do not run the model: they queue the request for a worker and answer 202
with a `request_id`, and the app polls `GET /ai/requests/:id`. `OLLAMA_MODEL` names the model every
request uses, and some worker must serve it. The web app handles both: it takes a synchronous
answer as it is and polls a 202. With `AI_ENGINE=ollama` (the default, where the server runs the
model and waits) a worker is idle.

A request waits for its preferred worker (the one with the model loaded, then the least busy; a
server that nudges its workers gives it to whichever claims it first). If
that worker stops sending heartbeats (30 s), is disabled, or its lease (60 s) runs out, any other
worker that serves the model takes the request over; the first answer wins. A request fails as
`unavailable` when no worker is up for its model (at once, or after 2 minutes if the last one went
away), or after three workers took it and went silent. A serverless server has no timer to notice
this with, so it looks while the app polls for the answer.

## Set up

1. In the server's admin console (**AI workers**), make a worker. Its secret (`aiw_…`) is shown once;
   a new one can be made later, which stops the old one at once.
2. Pull the models it will serve:

```bash
ollama pull gemma4
```

3. Give the worker its settings as environment variables (a `.env` in `packages/ai-worker` is read
   by the `start` script):

| Variable                 | Default                  | Meaning                                                                    |
| ------------------------ | ------------------------ | -------------------------------------------------------------------------- |
| `WORKER_SERVER_URL`      | required                 | The sync server, such as `https://sync.example.com`.                       |
| `WORKER_SECRET`          | required                 | The secret the console showed.                                             |
| `WORKER_MODELS`          | required                 | Models to serve, comma separated. Each needs its own entry in the console. |
| `OLLAMA_URL`             | `http://localhost:11434` | Where Ollama listens.                                                      |
| `WORKER_MAX_CONCURRENCY` | `1`                      | Requests run at once (the server enforces it too).                         |
| `AI_TIMEOUT_MS`          | `120000`                 | How long one model request may take.                                       |
| `WORKER_HEARTBEAT_MS`    | `5000`                   | How often it tells the server it is alive.                                 |
| `WORKER_CLAIM_WAIT_MS`   | `20000`                  | How long one claim waits for work (1 to 25 seconds).                       |
| `WORKER_NUDGE_PORT`      | none                     | The port to take nudges on. Without it the worker always asks by itself.   |
| `WORKER_NUDGE_HOST`      | `127.0.0.1`              | The address that port is open on.                                          |
| `WORKER_IDLE_CHECK_MS`   | `3600000`                | How often an idle, nudged worker still checks in.                          |

```bash
npm run start --workspace packages/ai-worker
```

Stop it with Ctrl+C: what it was running is given back to the queue for another worker.

### On Windows, over SSH

A program started in an SSH session ends with it. From the repository's folder, in PowerShell, this
starts the worker outside the session and writes its log to your user folder:

```powershell
Invoke-CimMethod Win32_Process -MethodName Create -Arguments @{ CurrentDirectory = "$PWD\packages\ai-worker"; CommandLine = "cmd /c `"`"$((Get-Command node).Source)`" --env-file-if-exists=.env src\main.ts > `"$HOME\chefe-worker.log`" 2>&1`"" }
Get-Content $HOME\chefe-worker.log -Tail 50 -Wait
```

It does not start again after a reboot. Ollama's own app logs to `%LOCALAPPDATA%\Ollama\server.log`.

## Idle workers and the nudge

A worker that asks for work all the time keeps a serverless server busy all the time. Instead, the
server can call the worker when there is something to do:

1. Give the worker a port to listen on: `WORKER_NUDGE_PORT=8787`.
2. Give that port a public `https://` address. With [Tailscale
   Funnel](https://tailscale.com/kb/1311/tailscale-funnel), on the worker's machine:

   ```bash
   tailscale funnel --bg 8787
   ```

   It prints the address (`https://<machine>.<tailnet>.ts.net`) and, the first time, asks you to
   turn Funnel on for your tailnet. `--bg` keeps it on after a restart; `tailscale funnel status`
   shows it and `tailscale funnel reset` turns it off.

3. In the admin console (**AI workers**, the worker's page), set **Nudge address** to it.

Within seconds the worker hears that it is nudged and goes quiet: it asks once, and then sends
nothing until it is nudged (or once an hour). The server nudges it when a request is queued, when
the app asks whether AI is available, and every 10 seconds while a request waits. While it has
requests to run, it heartbeats and claims as usual.

- The address is public, but it does one thing: a `POST` signed with the hash of the worker's secret
  makes the worker ask **its own** server for work. Anything else gets 401. Ollama is not exposed.
- A machine that is asleep or off does not answer. The console shows it as **unreachable**, and the
  app is told at once that no worker is running (after at most 4 seconds), unless it can be woken
  (below).
- After taking the nudge address away in the console, restart the worker: an idle one would only
  notice at its next check-in.
- Without the port, or without the address, the worker polls as before.

## Waking a sleeping worker

A nudge is a web request, which a sleeping computer cannot answer. A **wake relay** on a machine
that is always on, on the same network, can: it stands at the worker's nudge address, passes each
nudge on, and when the worker's machine does not answer, asks
[UpSnap](https://github.com/seriousm4x/UpSnap) to wake it with Wake-on-LAN.

```
server ──nudge──▶ relay (always on) ──nudge──▶ worker (sleeps)
                     └──wake──▶ UpSnap ──magic packet──▶ worker's machine
```

Workers have a **priority** on their console page, 1 first. The server gives work to the first in
that order that is up with room. When none is, it wakes one sleeping machine, the first in order, and
tries the next only after that one has had its whole wake timeout. Asking whether AI is available
wakes only the first in order, so put the machine you would rather leave asleep further down.

The server asks for a wake only when no worker that serves the model is up with room: when the app asks whether
AI is available, when a request is queued, and while one waits. The request stays queued while the
machine starts ("waking" in the console), and fails if nothing has answered after two minutes, or
after the worker's wake timeout when that is longer (90 seconds unless changed).

Check first that UpSnap's own **Wake** button wakes the machine from sleep. Then, with Ollama and
the worker running on it as above:

1. **In UpSnap**, make a user for the relay and give it the **power** permission on that one device,
   nothing else. UpSnap has no API keys, so the relay logs in with this user's password. Note the
   device's record id (15 characters; PocketBase's dashboard at `<UpSnap address>/_/`, `devices`).
2. **On the always-on machine**, make the relay's key from the worker's secret. The relay keeps only
   this hash, which checks nudges and cannot read any job:

   ```bash
   read -rsp "Worker secret: " s; echo; printf %s "$s" | openssl dgst -sha256 -binary | openssl base64 | tr '+/' '-_' | tr -d '='; unset s
   ```

3. Write the settings to a file only you can read, such as `~/chefe-relay.env`:

   | Setting            | Value                                                |
   | ------------------ | ---------------------------------------------------- |
   | `WAKE_TARGET_URL`  | The worker machine's `https://….ts.net` address      |
   | `WAKE_NUDGE_KEY`   | What the command above printed                       |
   | `UPSNAP_URL`       | Where UpSnap is; `http://localhost:8090` if left out |
   | `UPSNAP_USERNAME`  | The relay's UpSnap user                              |
   | `UPSNAP_PASSWORD`  | Its password                                         |
   | `UPSNAP_DEVICE_ID` | The device's record id                               |
   | `WAKE_RELAY_PORT`  | `8788` if left out                                   |

4. Run it, with a checkout of this repository in `~/chef-e-book`:

   ```bash
   docker run --rm -v ~/chef-e-book:/app -w /app node:24 npm ci --ignore-scripts --omit=dev --workspace @recipe-book/ai-worker
   ```

   ```bash
   docker run -d --name chefe-wake-relay --restart unless-stopped --network host --env-file ~/chefe-relay.env -v ~/chef-e-book:/app -w /app node:24 node packages/ai-worker/src/relayMain.ts
   ```

5. Give it a public address. `tailscale funnel status` shows what the machine already serves; if
   nothing is on port 443:

   ```bash
   sudo tailscale funnel --bg 8788
   ```

   Otherwise add `--https=8443` before `8788`.

6. **In the admin console**, on the worker's page, set **Nudge address** to the relay's address and
   tick **Wake its machine when there is work**.

The worker's own address no longer has to be public: `tailscale serve --bg 8787` (after
`tailscale funnel reset`) keeps it reachable by the relay alone.

**On Windows**, a machine woken over the network with nobody at it goes back to sleep after about
two minutes, even while it is working. As administrator, to make that 15 minutes:

```powershell
powercfg /setacvalueindex SCHEME_CURRENT SUB_SLEEP 7bc4a2f9-d8fc-4469-b07b-33eb785aaca0 900
powercfg /setactive SCHEME_CURRENT
```

## What it does

- **Claims** with `POST /ai/worker/claim`, a long poll that answers 200 with a request or 204. The
  server gives it a request only if it serves the model, the job is running, and no other worker is
  preferred; and never more than `max_concurrency` at once.
- **Heartbeats** with `POST /ai/worker/heartbeat` every few seconds: the models Ollama holds in
  memory and the requests it is running. The server marks it up, renews those requests' leases, and
  answers with the ones to stop: a job an admin paused (its request goes back in the queue) or
  stopped (its request fails as `stopped`), and requests the worker no longer holds.
- **Runs** the same prompts the server used to run itself (`@recipe-book/ai`: `organizeIngredients`,
  `interpretRecipe`), so a request that takes several prompts is orchestrated where the model is.
- **Answers** with `POST /ai/worker/requests/:id/answer`: the response body of the matching `/ai/*`
  call, or an `error_reason`, with every prompt it ran (system prompt, prompt, answer, tokens,
  timings) for the job's trace. The first answer to arrive wins.
- A failure that is about what was asked (a timeout, a malformed answer) skips that item and
  carries on, as it always did; `unavailable` fails the request.
- A refused secret (wrong, rotated away, or the worker disabled) ends the program with a message,
  because waiting will not fix it. An unreachable server is retried with a growing pause.

The protocol's shapes are in `packages/shared/src/ai/aiWorker.ts`.
