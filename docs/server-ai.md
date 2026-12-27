# Server AI

The sync server can run a language model through [Ollama](https://ollama.com) so the app can
tidy up what it imports. The model runs on your own machine; nothing is sent to a hosted service.

## Set up

```bash
ollama serve
```

```bash
ollama pull gemma4
```

```bash
npm run server
```

Check that it is ready:

```bash
curl http://localhost:3001/ai/status
```

`{"available":true,"engine":"ollama","model":"gemma4"}` means it is. Otherwise `reason` says
what is missing.

## Use it from the web app

The web app runs AI on a server the book user has linked on their **profile** (Servers), logged in.
With a license required (the default), they also need a license there (see Licenses and jobs),
which they ask for under that server on their profile ("Server AI": an email address or phone
number checked with a code, then an admin approves it on the console's License requests page). The
web app's [env template](../packages/web/.env.example) points the link form at a local server:

```bash
cp packages/web/.env.example packages/web/.env
```

```bash
npm run web
```

Then, on the import dialog, tick **Use server AI**, pick the server if several can run it, and
choose the jobs to give it. A server that cannot run it for this user says why.

## Settings

Environment variables of the server
([`ServerConfig`](../packages/server/src/config.ts)). To keep your own, copy the
[env template](../packages/server/.env.example) to `packages/server/.env`, which `npm run server`
reads:

| Variable                | Default                  | Meaning                                                                                                       |
| ----------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------- |
| `AI_ENGINE`             | `ollama`                 | `ollama`, `workers` (queue for AI workers, see [ai-worker.md](ai-worker.md)), or `none` to turn server AI off |
| `OLLAMA_URL`            | `http://localhost:11434` | Where Ollama listens                                                                                          |
| `OLLAMA_MODEL`          | `gemma4`                 | Any pulled model that supports structured output                                                              |
| `AI_TIMEOUT_MS`         | `30000`                  | How long one model request may take                                                                           |
| `AI_MAX_CONCURRENCY`    | `1`                      | Requests sent to Ollama at once; the rest wait                                                                |
| `CORS_ORIGINS`          | `http://localhost:5173`  | Comma-separated web origins that may call the server                                                          |
| `AI_REQUIRE_LICENSE`    | `true`                   | Run AI only as licensed, traced jobs (see Licenses)                                                           |
| `AI_JOB_RETENTION_DAYS` | `30`                     | Days a job's prompts and answers are kept                                                                     |

## How it behaves

- Each request sends a JSON schema as the answer format and checks the answer against it. A
  malformed or cut-off answer is asked for once more, with a little randomness and a repetition
  penalty; other failures are not retried.
- Every answer has a length limit (`num_predict`) sized to what was asked. A model stuck repeating
  itself is then cut off in seconds instead of running until the timeout.
- Thinking is turned off (`think: false`).
- The first try uses `temperature: 0` and a fixed seed. That makes answers repeatable for the same model
  build in practice, but it is not guaranteed.
- A small model gets things wrong. Treat its answers as suggestions for a person to review.

## Skipped items

A request that times out, or answers unusably twice, does not stop the import:

- **Ingredients** go ten to a prompt. When a prompt fails, its ingredients are asked about one by
  one, and only those that fail again are skipped.
- **Recipe text** is one block to a prompt, so only that block is skipped.
- **Containers** are one prompt to a recipe; when it fails, that recipe's ingredients stay ungrouped.

The response lists their ids in `skipped`. The preview and result show them under "Skipped by AI".
Skipped ingredients are imported with the label `ai-skipped` (unless the book already has the
ingredient and it is not being overwritten), and skipped text blocks get a note. Notes are saved but
no screen shows them yet. A model that cannot be reached at all still stops the run with an error.

## Choosing a model

Measured on 2026-12-11 on an Apple M4 Max with 48 GB of memory, over the 208 blocks of recipe text
in a 50-recipe sample, before answers had a length limit:

| Model              | Median | 99th percentile | Slowest | Timed out | Text copied wrongly |
| ------------------ | ------ | --------------- | ------- | --------- | ------------------- |
| `gemma4`           | 1.6 s  | 4.4 s           | 5.7 s   | 0         | 1                   |
| `qwen2.5:3b`       | 1.1 s  | 4.6 s           | 90 s    | 1         | 15                  |
| `qwen2.5-coder:7b` | 1.4 s  | 90 s            | 90 s    | 4         | 14                  |

`gemma4` is the default: it is a little slower at the median but has no long tail. It is a 9.6 GB
download. On ingredients it suggests about twice as many changes as `qwen2.5:3b`, including more
vague parents (such as "Powder"), so look over the preview.

## Organize ingredients

`POST /ai/organize-ingredients` suggests parents for the ingredients being imported. To keep prompts
short, each ingredient is only offered parents and siblings that **share words with its name**
(`parentCandidates`): "Cheese" for "Cheddar Cheese", or "White Onion" beside "Red Onion". A model is
therefore never asked whether "Cheddar" belongs under "Cheese" unless one name contains the other's
words. A sibling is only offered so a new parent can be suggested for the two: an answer that makes
one the parent of the other is dropped (`isBroaderName`).

### Merging duplicates

An ingredient that only adds a serving phrase to another ("Chopped Parsley for garnish" beside
"Chopped Parsley") is suggested as a **merge** without asking the model (`servingPhraseMerges`). The
model can suggest merges too, between names where one has all the other's words. Only ingredients
being imported can be merged away. Their imported recipes use the other ingredient and keep the
extra words as a note. A merge is not remembered: importing the same file again without the AI
creates the ingredient.

### Changing a suggestion

On the preview, "✎" changes what a suggestion does (merge into, or put under) and with which
ingredient: one the book or the file has, or a new name.

## Interpret instructions

`POST /ai/interpret-instructions` reads one recipe's blocks of text into steps: an action verb, the
ingredients and equipment it uses, how long it takes, and the part of the text it came from. The
model only has to show where each step starts; the text is cut there, so nothing in it is lost or
reworded. If its pieces cannot be found in the block, the whole text goes on a single step.

Durations are **not** asked of the model, which mistakes temperatures for times: they are read from
each step's words (`parseDurationSeconds`), in digits or written out ("one hour", "half an hour"),
taking the longer end of a range. The model's equipment is kept only when the step's words name it
(`mentionsEquipment`: the name, or a word that means it, such as "bake" for the oven), because small
models attach tools to steps that use none; a tool a step only implies is left to add by hand. Blocks
are sent one per prompt, because a small model given several skips some.

## Infer containers

With `containers` (the container types to pick from, `COMMON_CONTAINERS`), the same request also
groups the recipe's ingredients by what they are combined in: "Bowl — dry ingredients",
"Skillet — beef mixture". The app moves those ingredient rows into a container on the recipe. With
`containers_only` as well, only the containers are inferred.

When both are wanted, **one prompt reads the whole recipe** and answers with the containers first and
then the steps. What it leaves out is asked the slower way: blocks with no steps one by one, and, when
the prompt fails altogether, the containers by themselves and every block on its own.

A step often acts on a whole container ("add the flour mixture"). The model tends to list only the
flour, so the step's words are read for it (`mentionedContainers`) and the step gets everything in that
container.

### Why one prompt

Measured on 2026-12-19 with `gemma4` on an Apple M4 Max with 48 GB of memory, over a 50-recipe sample.
Grouping is scored on 33 recipes grouped by hand, as the F1 of the pairs of ingredients put together.
"Mixtures" are 18 steps that name one, such as "add flour mixture", and count when the step has all its
ingredients. These were prototypes, without the second asks and the reading of step words above:

| Design                                    | Time  | Grouping | Mixtures | Steps |
| ----------------------------------------- | ----- | -------- | -------- | ----- |
| Steps only, a prompt per block            | 376 s | none     | 3 of 18  | 445   |
| Steps, then containers from the steps     | 484 s | 0.75     | 7 of 18  | 445   |
| Containers, then steps knowing them       | 429 s | 0.85     | 9 of 18  | 492   |
| **Both in one prompt per recipe**         | 382 s | 0.91     | 10 of 18 | 422   |
| Both in one prompt per block, carrying on | 439 s | 0.83     | 8 of 18  | 416   |

As built:

| Asked for            | Time  | Median | Slowest | Grouping | Mixtures | Steps |
| -------------------- | ----- | ------ | ------- | -------- | -------- | ----- |
| Steps                | 356 s | 6.9 s  | 14.4 s  | none     | 3 of 18  | 445   |
| Steps and containers | 397 s | 8.0 s  | 14.8 s  | 0.87     | 16 of 18 | 436   |
| Containers           | 89 s  | 1.6 s  | 3.6 s   | 0.86     | none     | none  |

Asking for both takes 12% longer than the steps alone; asking separately would take 25% longer. The
rule for mixtures was written with these 18 steps in view, so expect less on other recipes. Groups are
rarely wrong but often incomplete: an ingredient stirred in later may be left loose. One prompt per
recipe is longer than one per block, so a slow machine may need a higher `AI_TIMEOUT_MS`; a recipe that
times out falls back to the smaller prompts.

## Licenses and jobs

With `AI_REQUIRE_LICENSE` (the default) the server runs AI only for a logged-in book user whose
server user is in a group holding a running license (see `docs/server-admin-plan.md`). The app
starts a **job** (`POST /ai/jobs`), names it on every request, and finishes it. Each request is one
step of the job, recorded with its prompts, the model's answer, timings and tokens, and an admin can
pause, resume or stop the job, or delete what it recorded, on the admin console's **AI jobs** page.
Prompts and answers are cleared after `AI_JOB_RETENTION_DAYS`; what a job used is kept, for the
license's monthly limits.

The web app's import starts one job for each kind of work (organizing ingredients, interpreting
instructions; inferring containers is part of the latter, as it reads the same text). While an admin has paused it, the import says so and asks again every 15 seconds; a
stopped job, a missing license or a used-up limit ends the AI part of the import, which can still
go on without it.

## Security

`/ai/status` needs no login. With `AI_REQUIRE_LICENSE`, the AI requests need a login and a license;
without it, any program that can reach the port can use them. `CORS_ORIGINS` only limits which web
pages a browser will let call the server. Run it on a machine and network you trust.
