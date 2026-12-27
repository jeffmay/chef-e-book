import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { afterEach, describe, expect, it } from "vitest";
import { createPgDb } from "../pgDb.ts";
import { INT8_OID, parseInt8 } from "../db.ts";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function server() {
  const pglite = new PGlite({ parsers: { [INT8_OID]: parseInt8 } });
  const socket = new PGLiteSocketServer({ db: pglite, port: 0, maxConnections: 10 });
  await socket.start();
  cleanups.push(async () => {
    await socket.stop();
    await pglite.close();
  });
  return `postgres://postgres@${socket.getServerConn()}/postgres?sslmode=disable`;
}

describe("createPgDb pool size", () => {
  it("lets a query wait for the only connection while a transaction holds it, when max is 1", async () => {
    const db = createPgDb(await server(), { max: 1 });
    cleanups.push(() => db.close());

    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const transaction = db.transaction(async (tx) => {
      await tx.query("SELECT 1");
      await held;
    });
    // Let the transaction take the connection before the query asks for one
    await new Promise((resolve) => setTimeout(resolve, 50));

    let answered = false;
    const query = db.query("SELECT 2 AS two").then((result) => {
      answered = true;
      return result;
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(answered).toBe(false);

    release();
    await transaction;
    expect((await query).rows).toEqual([{ two: 2 }]);
  });
});
