// Loaded with `node --import` ahead of the dev server and the admin commands (after `.env`, before
// the settings are read), so they share one database.
import { existsSync } from "node:fs";
import { CLONE_FOLDER, DATABASE_NAME_FILE, dockerCompose } from "../dev/devDatabase.ts";
import { setDatabaseUrl } from "../dev/setDatabaseUrl.ts";

try {
  await setDatabaseUrl({
    env: process.env,
    log: console.log,
    compose: dockerCompose,
    nameFile: DATABASE_NAME_FILE,
    cloneFolder: CLONE_FOLDER,
    hasPgliteData: existsSync("./data/admin-db"),
  });
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
