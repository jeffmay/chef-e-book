# Server AI

The sync server can run a small language model through [Ollama](https://ollama.com) so the app can
tidy up what it imports. The model runs on your own machine; nothing is sent to a hosted service.

## Set up

```bash
ollama serve
```

```bash
ollama pull qwen2.5:3b
```

```bash
npm run server
```

Check that it is ready:

```bash
curl http://localhost:3001/ai/status
```

`{"available":true,"engine":"ollama","model":"qwen2.5:3b"}` means it is. Otherwise `reason` says
what is missing.

## Point the web app at the server

The web app only offers server AI when it was started knowing where the server is. Copy the web
app's [env template](../packages/web/.env.example), which points at a local server, then restart it:

```bash
cp packages/web/.env.example packages/web/.env
```

```bash
npm run web
```

Then, on the import dialog, tick **Use server AI** and choose the jobs to give it.

## Settings

Environment variables of the server
([`ServerConfig`](../packages/server/src/config.ts)). To keep your own, copy the
[env template](../packages/server/.env.example) to `packages/server/.env`, which `npm run server`
reads:

| Variable             | Default                  | Meaning                                              |
| -------------------- | ------------------------ | ---------------------------------------------------- |
| `AI_ENGINE`          | `ollama`                 | `ollama`, or `none` to turn server AI off            |
| `OLLAMA_URL`         | `http://localhost:11434` | Where Ollama listens                                 |
| `OLLAMA_MODEL`       | `qwen2.5:3b`             | Any pulled model that supports structured output     |
| `AI_TIMEOUT_MS`      | `30000`                  | How long one model request may take                  |
| `AI_MAX_CONCURRENCY` | `1`                      | Requests sent to Ollama at once; the rest wait       |
| `CORS_ORIGINS`       | `http://localhost:5173`  | Comma-separated web origins that may call the server |

## How it behaves

- Each request sends a JSON schema as the answer format and checks the answer against it. A
  malformed answer is asked for once more; other failures are not retried.
- Requests use `temperature: 0` and a fixed seed. That makes answers repeatable for the same model
  build in practice, but it is not guaranteed.
- A small model gets things wrong. Treat its answers as suggestions for a person to review.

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

## Security

The server has **no authentication**. `CORS_ORIGINS` only limits which web pages a browser will let
call it; any program that can reach the port can use the AI and sync endpoints. Run it on a machine
and network you trust.
