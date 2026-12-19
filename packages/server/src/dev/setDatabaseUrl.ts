import { type DevDatabaseOptions, startDevDatabase } from "./devDatabase.ts";

export type SetDatabaseUrlOptions = DevDatabaseOptions & {
  env: Record<string, string | undefined>;
  log: (line: string) => void;
  /** Whether this clone has an admin database from before the container, at `./data/admin-db`. */
  hasPgliteData: boolean;
};

/**
 * Points `DATABASE_URL` at this clone's database in the shared Postgres container, unless it is
 * already set.
 */
export async function setDatabaseUrl(options: SetDatabaseUrlOptions): Promise<void> {
  const { env, log } = options;
  if (env.DATABASE_URL !== undefined) return;
  try {
    const database = await startDevDatabase(options);
    env.DATABASE_URL = database.url;
    log(`Admin database: ${database.name} in the Postgres container on port ${database.port}`);
  } catch (cause) {
    throw new Error(
      "Could not use the Postgres container. Start Docker, or set " +
        "DATABASE_URL=pglite://./data/admin-db in packages/server/.env to run without it.",
      { cause },
    );
  }
  if (options.hasPgliteData) {
    log(
      "The admin database in packages/server/data/admin-db is not being used. To go back to it, " +
        "set DATABASE_URL=pglite://./data/admin-db in packages/server/.env.",
    );
  }
}
