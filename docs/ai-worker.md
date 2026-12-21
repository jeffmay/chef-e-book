# AI worker

An AI worker is a small program that runs next to an [Ollama](https://ollama.com) and pulls AI
requests from a sync server's queue (`docs/serverless-plan.md`, PRs 9 to 12). The model stays on your
own machine; the server (which may be serverless and far away) never needs to reach it. The worker
dials out, so it works behind a router with no open port.

**Turn it on** with `AI_ENGINE=workers` on the server. Then `POST /ai/organize-ingredients` and
`/interpret-instructions` do not run the model: they queue the request for a worker and answer 202
with a `request_id`, and the app polls `GET /ai/requests/:id`. `OLLAMA_MODEL` names the model every
request uses, and some worker must serve it. The web app handles both: it takes a synchronous
answer as it is and polls a 202. With `AI_ENGINE=ollama` (the default, where the server runs the
model and waits) a worker is idle.

A request waits for its preferred worker (the one with the model loaded, then the least busy). If
that worker stops sending heartbeats (30 s), is disabled, or its lease (60 s) runs out, any other
worker that serves the model takes the request over; the first answer wins. A request fails as
`unavailable` when no worker is up for its model (at once, or after 2 minutes if the last one went
away), or after three workers took it and went silent.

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

```bash
npm run start --workspace packages/ai-worker
```

Stop it with Ctrl+C: what it was running is given back to the queue for another worker.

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
