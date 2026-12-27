import { describe, expect, it } from "vitest";
import { createUpSnapWake } from "../upsnap.ts";

const DEVICE = "abc123def456ghi";

/** UpSnap in memory: logging in gives the next token, and `valid` says which tokens still work. */
function upsnap() {
  const calls: { url: string; auth: string | null; body: string }[] = [];
  const state = { logins: 0, valid: new Set<string>(), loginStatus: 200, wakeStatus: 200 };
  const wake = createUpSnapWake({
    url: "http://upsnap.test:8090/",
    username: "relay",
    password: "not-a-real-password",
    deviceId: DEVICE,
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const auth = request.headers.get("Authorization");
      calls.push({ url: request.url, auth, body: await request.text() });
      if (request.method === "POST") {
        if (state.loginStatus !== 200) return new Response(null, { status: state.loginStatus });
        state.logins += 1;
        const token = `token-${state.logins}`;
        state.valid.add(token);
        return Response.json({ token, record: {} });
      }
      const known = state.valid.has(auth?.replace("Bearer ", "") ?? "");
      return new Response("{}", { status: known ? state.wakeStatus : 401 });
    },
  });
  return { calls, state, wake };
}

describe("waking through UpSnap", () => {
  it("logs in once, then asks for the device to be woken without waiting for it", async () => {
    const { calls, wake } = upsnap();

    await wake();
    await wake();

    expect(calls.map((call) => call.url)).toEqual([
      "http://upsnap.test:8090/api/collections/users/auth-with-password",
      `http://upsnap.test:8090/api/upsnap/wake/${DEVICE}?async=true`,
      `http://upsnap.test:8090/api/upsnap/wake/${DEVICE}?async=true`,
    ]);
    expect(JSON.parse(calls[0]?.body ?? "")).toEqual({
      identity: "relay",
      password: "not-a-real-password",
    });
    expect(calls[2]?.auth).toBe("Bearer token-1");
  });

  it("logs in again when the kept token has run out", async () => {
    const { calls, state, wake } = upsnap();
    await wake();
    state.valid.clear();

    await wake();

    expect(state.logins).toBe(2);
    expect(calls.at(-1)?.auth).toBe("Bearer token-2");
  });

  it("says why when it cannot log in or may not wake the device", async () => {
    const refused = upsnap();
    refused.state.loginStatus = 400;
    await expect(refused.wake()).rejects.toThrow("UpSnap refused the log in (400).");

    const forbidden = upsnap();
    forbidden.state.wakeStatus = 403;
    await expect(forbidden.wake()).rejects.toThrow("UpSnap would not wake the device (403).");
    expect(forbidden.state.logins).toBe(1);
  });
});
