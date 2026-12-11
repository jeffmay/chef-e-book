import { describe, expect, it } from "vitest";
import { EphemeralStore } from "../ephemeral.ts";

describe("EphemeralStore", () => {
  it("keeps a value until it expires", () => {
    const clock = { now: 0 };
    const store = new EphemeralStore<string>(() => clock.now);
    store.put("k", "v", 100);
    expect(store.peek("k")).toBe("v");
    clock.now = 99;
    expect(store.peek("k")).toBe("v");
    clock.now = 100;
    expect(store.peek("k")).toBeUndefined();
  });

  it("gives a taken value out only once", () => {
    const store = new EphemeralStore<string>();
    store.put("k", "v", 1000);
    expect(store.take("k")).toBe("v");
    expect(store.take("k")).toBeUndefined();
  });
});
