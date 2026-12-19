See [AGENTS.md](AGENTS.md)

## Development database

`npm run server` keeps the admin database in Postgres, which it starts with Docker Compose
([`compose.yaml`](compose.yaml)). Every clone and git worktree on your machine shares that one
container, and each gets a database of its own in it. Docker has to be running.

```bash
npm run db:up
```

starts it by hand and prints this clone's address.

```bash
npm run db:down
```

stops it for every clone, keeping the data.

To change what is used, set these in `packages/server/.env`:

| To…                               | Set                                                               |
| --------------------------------- | ----------------------------------------------------------------- |
| give this clone its own container | `COMPOSE_PROJECT_NAME=chefe-mine` and `CHEFE_POSTGRES_PORT=54330` |
| use another Postgres              | `DATABASE_URL=postgres://user:password@host:5432/name`            |
| run without Docker (PGlite)       | `DATABASE_URL=pglite://./data/admin-db`                           |

`npm start` is not affected: it reads `DATABASE_URL` from the real environment and defaults to
PGlite.
