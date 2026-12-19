import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Compose, startDevDatabase } from "../devDatabase.ts";
import { setDatabaseUrl } from "../setDatabaseUrl.ts";

let folder: string;
let nameFile: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "dev-database-"));
  nameFile = join(folder, "data", "database_name");
});

afterEach(() => rm(folder, { recursive: true, force: true }));

/** A `docker compose` with one Postgres service, remembering what it was asked to do. */
function fakeCompose({ port = "127.0.0.1:54329\n", databases = new Set<string>() } = {}) {
  const calls: string[][] = [];
  const compose: Compose = async (args) => {
    calls.push([...args]);
    if (args[0] === "port") return port;
    if (args.includes("psql")) {
      const name = /datname = '(.*)'/.exec(args.at(-1) ?? "")?.[1] ?? "";
      return databases.has(name) ? "1\n" : "\n";
    }
    if (args.includes("createdb")) databases.add(args.at(-1) ?? "");
    return "";
  };
  const created = () =>
    calls.filter((args) => args.includes("createdb")).map((args) => args.at(-1));
  return { compose, calls, databases, created };
}

describe("startDevDatabase", () => {
  it("starts the container without recreating it, and creates the clone's database", async () => {
    const docker = fakeCompose();

    const database = await startDevDatabase({
      compose: docker.compose,
      nameFile,
      cloneFolder: "Chef E-Book.ace",
    });

    expect(docker.calls[0]).toEqual(["up", "--detach", "--no-recreate", "--wait", "postgres"]);
    expect(database.name).toMatch(/^chef_e_book_ace_[0-9a-f]{6}$/);
    expect(docker.created()).toEqual([database.name]);
    expect(database.url).toBe(`postgres://chefe:chefe@127.0.0.1:54329/${database.name}`);
  });

  it("connects to the port the container has, whichever clone chose it", async () => {
    const docker = fakeCompose({ port: "127.0.0.1:6000\n" });

    const database = await startDevDatabase({
      compose: docker.compose,
      nameFile,
      cloneFolder: "clone",
    });

    expect(database.port).toBe(6000);
    expect(database.url).toContain("@127.0.0.1:6000/");
  });

  it("uses the same database again without creating it", async () => {
    const docker = fakeCompose();
    const options = { compose: docker.compose, nameFile, cloneFolder: "clone" };
    const first = await startDevDatabase(options);

    const second = await startDevDatabase(options);

    expect(second.name).toBe(first.name);
    expect(docker.created()).toEqual([first.name]);
    expect(await readFile(nameFile, "utf8")).toBe(`${first.name}\n`);
  });

  it("gives clones in folders of the same name their own databases", async () => {
    const docker = fakeCompose();

    const one = await startDevDatabase({ compose: docker.compose, nameFile, cloneFolder: "clone" });
    const other = await startDevDatabase({
      compose: docker.compose,
      nameFile: join(folder, "other", "database_name"),
      cloneFolder: "clone",
    });

    expect(other.name).not.toBe(one.name);
  });

  it("keeps a long folder name within Postgres's limit", async () => {
    const docker = fakeCompose();

    const database = await startDevDatabase({
      compose: docker.compose,
      nameFile,
      cloneFolder: "a".repeat(200),
    });

    expect(database.name).toHaveLength(55);
  });

  it("refuses a stored name that is not a database name", async () => {
    const docker = fakeCompose();
    await startDevDatabase({ compose: docker.compose, nameFile, cloneFolder: "clone" });
    await writeFile(nameFile, "x'; DROP DATABASE chefe; --\n");
    docker.calls.length = 0;

    await expect(
      startDevDatabase({ compose: docker.compose, nameFile, cloneFolder: "clone" }),
    ).rejects.toThrow();
    expect(docker.calls.some((args) => args.includes("psql"))).toBe(false);
  });
});

describe("setDatabaseUrl", () => {
  function options(env: Record<string, string | undefined>, compose: Compose) {
    const lines: string[] = [];
    return {
      lines,
      options: {
        env,
        compose,
        nameFile,
        cloneFolder: "clone",
        log: (line: string) => lines.push(line),
        hasPgliteData: false,
      },
    };
  }

  it("points an unset DATABASE_URL at the container", async () => {
    const env: Record<string, string | undefined> = {};
    const setUp = options(env, fakeCompose().compose);

    await setDatabaseUrl(setUp.options);

    expect(env.DATABASE_URL).toMatch(/^postgres:\/\/chefe:chefe@127\.0\.0\.1:54329\/clone_/);
    expect(setUp.lines).toEqual([expect.stringContaining("on port 54329")]);
  });

  it("leaves a DATABASE_URL that is set alone, without touching Docker", async () => {
    const env = { DATABASE_URL: "pglite://./data/admin-db" };
    const docker = fakeCompose();

    await setDatabaseUrl(options(env, docker.compose).options);

    expect(env.DATABASE_URL).toBe("pglite://./data/admin-db");
    expect(docker.calls).toEqual([]);
  });

  it("says that an older PGlite database is no longer used", async () => {
    const setUp = options({}, fakeCompose().compose);

    await setDatabaseUrl({ ...setUp.options, hasPgliteData: true });

    expect(setUp.lines.at(-1)).toContain("data/admin-db is not being used");
  });

  it("says how to run without Docker when the container cannot start", async () => {
    const env: Record<string, string | undefined> = {};
    const broken: Compose = async () => {
      throw new Error("Cannot connect to the Docker daemon");
    };

    await expect(setDatabaseUrl(options(env, broken).options)).rejects.toThrow(
      "Start Docker, or set DATABASE_URL=pglite://./data/admin-db",
    );
    expect(env.DATABASE_URL).toBeUndefined();
  });
});
