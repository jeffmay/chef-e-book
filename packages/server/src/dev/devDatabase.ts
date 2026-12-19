/**
 * The Postgres that development uses: one container for every clone on this machine
 * (`compose.yaml`), with a database for each clone inside it.
 */
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { DatabaseUrl } from "@recipe-book/admin";
import { Companion } from "@recipe-book/shared";
import { type } from "arktype";

/** Settings `compose.yaml` reads, which the server itself does not. */
export const DEV_DATABASE_SETTINGS = ["COMPOSE_PROJECT_NAME", "CHEFE_POSTGRES_PORT"] as const;

const REPOSITORY_ROOT = new URL("../../../../", import.meta.url);
/** The folder of this clone, whose name its database is named after. */
export const CLONE_FOLDER = basename(fileURLToPath(REPOSITORY_ROOT));
/**
 * Where a clone remembers its database. It is in the data folder on purpose: the database holds
 * secrets sealed with the key kept there, so the two belong together.
 */
export const DATABASE_NAME_FILE = "./data/database_name";

const DatabaseName = Companion("DatabaseName", type(/^[a-z0-9_]{1,63}$/));
type DatabaseName = typeof DatabaseName.type.infer;

/** `docker compose port` answers `<address>:<port>`. */
const PublishedPort = type("string.trim")
  .pipe((address) => address.slice(address.lastIndexOf(":") + 1))
  .to("string.integer.parse")
  .to("1 <= number.integer <= 65535");

/** Runs `docker compose` with this repository's `compose.yaml` and gives what it printed. */
export type Compose = (args: readonly string[]) => Promise<string>;

export const dockerCompose: Compose = (args) =>
  new Promise((resolve, reject) => {
    const file = fileURLToPath(new URL("compose.yaml", REPOSITORY_ROOT));
    const child = execFile("docker", ["compose", "--file", file, ...args], (error, stdout) => {
      if (error) reject(new Error(`docker compose ${args.join(" ")} failed`, { cause: error }));
      else resolve(stdout);
    });
    // Image downloads and Docker's own complaints show as they happen
    child.stderr?.pipe(process.stderr);
  });

export type DevDatabase = { url: DatabaseUrl; name: DatabaseName; port: number };

export type DevDatabaseOptions = {
  compose: Compose;
  nameFile: string;
  cloneFolder: string;
};

/** This clone's database name, chosen on first use and read back from then on. */
async function loadDatabaseName(nameFile: string, cloneFolder: string): Promise<DatabaseName> {
  const slug = cloneFolder
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .slice(0, 48);
  // The random end keeps two clones in folders of the same name apart
  const chosen = `${slug}_${randomBytes(3).toString("hex")}`;
  await mkdir(dirname(nameFile), { recursive: true });
  // "wx" keeps the name already there; any other failure to write shows when it is read
  await writeFile(nameFile, `${chosen}\n`, { flag: "wx" }).catch(() => undefined);
  return DatabaseName.type.assert((await readFile(nameFile, "utf8")).trim());
}

/**
 * Starts the Postgres container unless it is running, makes this clone's database if it is new,
 * and answers with its address. A container that exists is used as it is, never recreated, since
 * other clones share it.
 */
export async function startDevDatabase(
  options: Readonly<DevDatabaseOptions>,
): Promise<DevDatabase> {
  const { compose } = options;
  await compose(["up", "--detach", "--no-recreate", "--wait", "postgres"]);
  // Ask which port it has: the clone that made the container may have chosen another
  const port = PublishedPort.assert(await compose(["port", "postgres", "5432"]));
  const name = await loadDatabaseName(options.nameFile, options.cloneFolder);

  const inContainer = ["exec", "-T", "postgres"];
  const found = await compose([
    ...inContainer,
    "psql",
    "--username=chefe",
    "--tuples-only",
    "--no-align",
    // Safe to quote: a DatabaseName is only letters, digits and underscores
    `--command=SELECT 1 FROM pg_database WHERE datname = '${name}'`,
  ]);
  if (found.trim() !== "1") {
    await compose([...inContainer, "createdb", "--username=chefe", name]);
  }
  return { url: `postgres://chefe:chefe@127.0.0.1:${port}/${name}`, name, port };
}
