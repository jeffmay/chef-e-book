import { describe, expect, it } from "vitest";
import { FakeBlobs } from "../../testing/fakeBlobs.ts";
import { createBlobCoordination } from "../blobs/blobCoordination.ts";
import { createBlobsVersionedStore } from "../blobs/versionedStore.ts";
import { createMemoryCoordination } from "../coordination.ts";
import type { KeyedLock } from "../keyedLock.ts";
import { MemoryKeyedLock } from "../keyedLock.ts";

const tick = () => new Promise((resolve) => setTimeout(resolve, 1));

/** Every `KeyedLock` implementation runs this suite; a shared one is added here. */
const IMPLEMENTATIONS = [
  ["MemoryKeyedLock", () => new MemoryKeyedLock()],
  ["createMemoryCoordination().locks", () => createMemoryCoordination().locks("test")],
  [
    "createBlobCoordination().locks",
    () =>
      createBlobCoordination(createBlobsVersionedStore(new FakeBlobs({ yields: 2 })), {
        lock: { pollMs: 1 },
      }).locks("test"),
  ],
] as const satisfies readonly (readonly [string, () => KeyedLock])[];

describe.each(IMPLEMENTATIONS)("KeyedLock contract: %s", (_name, make) => {
  it("runs work for the same key one at a time, in order", async () => {
    const lock = make();
    const log: string[] = [];
    const work = (name: string) => async () => {
      log.push(`start ${name}`);
      await tick();
      log.push(`end ${name}`);
      return name;
    };
    const results = await Promise.all([lock.run("k", work("a")), lock.run("k", work("b"))]);
    expect(results).toEqual(["a", "b"]);
    expect(log).toEqual(["start a", "end a", "start b", "end b"]);
  });

  it("lets different keys run together", async () => {
    const lock = make();
    const log: string[] = [];
    const work = (name: string) => async () => {
      log.push(`start ${name}`);
      await tick();
      log.push(`end ${name}`);
    };
    await Promise.all([lock.run("a", work("a")), lock.run("b", work("b"))]);
    expect(log.slice(0, 2)).toEqual(["start a", "start b"]);
  });

  it("keeps going after a failure, which reaches its caller", async () => {
    const lock = make();
    await expect(lock.run("k", () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    await expect(lock.run("k", async () => "ok")).resolves.toBe("ok");
  });

  it("still runs queued work when the work before it fails", async () => {
    const lock = make();
    const first = lock.run("k", async () => {
      await tick();
      throw new Error("boom");
    });
    const second = lock.run("k", async () => "after");
    await expect(first).rejects.toThrow("boom");
    await expect(second).resolves.toBe("after");
  });

  it("lets work holding one key take another, as the user lock then the usernames lock does", async () => {
    const lock = make();
    const log: string[] = [];
    await lock.run("user", async () => {
      log.push("user");
      await lock.run("usernames", async () => {
        log.push("usernames");
      });
    });
    expect(log).toEqual(["user", "usernames"]);
  });

  it("does not lose an update made by racing read-change-save work", async () => {
    const lock = make();
    let saved = 0;
    await Promise.all(
      Array.from({ length: 10 }, () =>
        lock.run("counter", async () => {
          const read = saved;
          await tick();
          saved = read + 1;
        }),
      ),
    );
    expect(saved).toBe(10);
  });
});

describe("createMemoryCoordination().locks", () => {
  it("keeps namespaces apart and gives the same lock for the same namespace", async () => {
    const coordination = createMemoryCoordination();
    expect(coordination.locks("a")).toBe(coordination.locks("a"));
    expect(coordination.locks("a")).not.toBe(coordination.locks("b"));
    const log: string[] = [];
    const work = (name: string) => async () => {
      log.push(`start ${name}`);
      await tick();
      log.push(`end ${name}`);
    };
    // The same key in two namespaces does not wait
    await Promise.all([
      coordination.locks("a").run("k", work("a")),
      coordination.locks("b").run("k", work("b")),
    ]);
    expect(log.slice(0, 2)).toEqual(["start a", "start b"]);
  });
});
