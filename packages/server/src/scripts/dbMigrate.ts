import { migrate, openDb } from "@recipe-book/admin";
import config from "../envConfig.ts";

/**
 * Brings the admin database (`DATABASE_URL`) up to date and exits. A deployment runs this before
 * its new functions go live: they never migrate, so a function that finds a table or column
 * missing means this has not run. Safe to run twice and from several places at once.
 */
const db = openDb(config.DATABASE_URL, { pool_max: 1 });
try {
  const ran = await migrate(db);
  console.log(ran.length > 0 ? `Migrated: ${ran.join(", ")}` : "The admin database is up to date.");
} catch (error) {
  // The reason only: a stack trace here would also print the connection string's host
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await db.close();
}
