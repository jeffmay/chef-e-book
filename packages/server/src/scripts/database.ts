// `npm run db:up` and `npm run db:down`: the development Postgres container by hand.
import {
  CLONE_FOLDER,
  DATABASE_NAME_FILE,
  dockerCompose,
  startDevDatabase,
} from "../dev/devDatabase.ts";

const command = process.argv[2];

if (command === "up") {
  const { url } = await startDevDatabase({
    compose: dockerCompose,
    nameFile: DATABASE_NAME_FILE,
    cloneFolder: CLONE_FOLDER,
  });
  console.log(url);
} else if (command === "down") {
  // The volume, and so every clone's database, is kept
  await dockerCompose(["down"]);
} else {
  console.error("Usage: database.ts up|down");
  process.exitCode = 1;
}
