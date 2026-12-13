import { describe, expect, it } from "vitest";
import { LocalMemoryStore } from "../localMemory.ts";
import { assertSafeKey } from "../types.ts";

describe("assertSafeKey", () => {
  it.each(["book-1", "AbC_09", "x".repeat(128)])("accepts %j", (key) => {
    expect(() => assertSafeKey(key)).not.toThrow();
  });

  it.each(["", "../etc/passwd", "a/b", "a.b", "x".repeat(129), "sp ace"])("refuses %j", (key) => {
    expect(() => assertSafeKey(key)).toThrow("Unsafe storage key");
  });

  it("is enforced by the stores", async () => {
    const store = new LocalMemoryStore();
    await expect(store.save("../x", new Uint8Array())).rejects.toThrow("Unsafe storage key");
    await expect(store.load("../x")).rejects.toThrow("Unsafe storage key");
    await expect(store.delete("../x")).rejects.toThrow("Unsafe storage key");
  });
});
