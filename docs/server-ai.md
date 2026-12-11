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

## Settings

Environment variables of the server (`packages/server/src/config.ts`):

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

## Security

The server has **no authentication**. `CORS_ORIGINS` only limits which web pages a browser will let
call it; any program that can reach the port can use the AI and sync endpoints. Run it on a machine
and network you trust.
