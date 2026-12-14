import { type DatabaseUrl, type Db, migrate, openDb } from "@recipe-book/admin";

/**
 * Opens the admin database and brings it up to date, logging the migrations it ran. When that
 * fails (a database a newer build migrated, a server that cannot be reached) it closes the
 * database and rejects with a message that says so, without the database's address, which may
 * hold a password.
 */
export async function openAdminDb(
  url: DatabaseUrl,
  log: (line: string) => void = console.log,
  open: (url: DatabaseUrl) => Db = openDb,
): Promise<Db> {
  const db = open(url);
  try {
    const migrated = await migrate(db);
    if (migrated.length > 0) log(`Admin database migrated: ${migrated.join(", ")}`);
    return db;
  } catch (cause) {
    await db.close().catch(() => undefined);
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`Could not bring the admin database up to date: ${reason}`, { cause });
  }
}

/** Ends a server that cannot start, with its reason on one line rather than a stack trace. */
export function exitOnStartupFailure(error: unknown): never {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
