import { fixedId, ServerUrl, UserId } from "@recipe-book/shared";
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { fakeUserServer } from "../../server/__tests__/fakeUserServer.ts";
import { type ServerAi, serverAi } from "../../server/serverAiClient.ts";
import type { AiServers } from "../useAiServers.ts";
import { besideServerName, useServerAiStatus } from "../useServerAiStatus.ts";

const ADA = fixedId(UserId, "ada");
const LICENSED = ServerUrl.type.assert("https://licensed.example.com");
const UNLICENSED = ServerUrl.type.assert("https://unlicensed.example.com");
const OPEN = ServerUrl.type.assert("https://open.example.com");
const DOWN = ServerUrl.type.assert("https://down.example.com");

/** Ada logged in on each of `servers`, licensed on `LICENSED` only, and the AI on each. */
function setUp(servers: readonly ServerUrl[]) {
  const fakes = new Map(
    servers.map((server) => {
      const fake = fakeUserServer(server);
      fake.state.session = ADA;
      return [server, fake] as const;
    }),
  );
  fakes.get(LICENSED)?.grantLicense(ADA, "ada");
  const open = fakes.get(OPEN);
  if (open !== undefined) open.ai.settings.license_required = false;
  const down = fakes.get(DOWN);
  if (down !== undefined) down.ai.settings.available = false;
  const ais = new Map<ServerUrl, ServerAi>();
  for (const [server, fake] of fakes) ais.set(server, serverAi(fake.api));
  const aiServers: AiServers = {
    servers,
    aiFor: (server) => {
      const ai = ais.get(server);
      if (ai === undefined) throw new Error(`No fake for ${server}`);
      return ai;
    },
  };
  return { fakes, aiServers };
}

describe("useServerAiStatus", () => {
  it("says which linked servers can run AI for the user, and why the others cannot", async () => {
    const { aiServers } = setUp([LICENSED, UNLICENSED, OPEN, DOWN]);

    const { result } = renderHook(() => useServerAiStatus(aiServers));

    expect(result.current.choices.map((choice) => choice.state)).toEqual([
      "checking",
      "checking",
      "checking",
      "checking",
    ]);
    await waitFor(() =>
      expect(result.current.choices.every((choice) => choice.state !== "checking")).toBe(true),
    );
    expect(result.current.choices).toEqual([
      expect.objectContaining({
        server: LICENSED,
        state: "ready",
        license: "unlimited (ada)",
        status: expect.objectContaining({ jobs: true, license_required: true }),
      }),
      {
        server: UNLICENSED,
        state: "unusable",
        reason: "You have no Server AI license there. Ask for one on your profile.",
      },
      expect.objectContaining({ server: OPEN, state: "ready", license: null }),
      { server: DOWN, state: "unusable", reason: "Ollama is not reachable." },
    ]);
  });

  it("asks again on recheck", async () => {
    const { fakes, aiServers } = setUp([UNLICENSED]);
    const { result } = renderHook(() => useServerAiStatus(aiServers));
    await waitFor(() => expect(result.current.choices[0]?.state).toBe("unusable"));

    fakes.get(UNLICENSED)?.grantLicense(ADA, "ada");
    act(() => result.current.recheck?.());

    expect(result.current.choices[0]?.state).toBe("checking");
    await waitFor(() => expect(result.current.choices[0]?.state).toBe("ready"));
  });

  it("says a logged-out server needs a login", async () => {
    const { fakes, aiServers } = setUp([LICENSED]);
    const fake = fakes.get(LICENSED);
    if (fake === undefined) throw new Error("No fake");
    fake.state.session = null;

    const { result } = renderHook(() => useServerAiStatus(aiServers));

    await waitFor(() =>
      expect(result.current.choices[0]).toEqual({
        server: LICENSED,
        state: "unusable",
        reason: "Log in to it again on your profile to use its AI.",
      }),
    );
  });

  it("says why it could not ask, without naming the server again", async () => {
    const { fakes, aiServers } = setUp([LICENSED, OPEN]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const unreachable = fakes.get(LICENSED);
    const failing = fakes.get(OPEN);
    if (unreachable === undefined || failing === undefined) throw new Error("No fake");
    vi.spyOn(unreachable.api, "aiStatus").mockResolvedValue({
      ok: false,
      status: 0,
      error: `${LICENSED} could not be reached: Failed to fetch`,
    });
    vi.spyOn(failing.api, "aiStatus").mockResolvedValue({
      ok: false,
      status: 502,
      error: `${OPEN} answered 502.`,
    });

    const { result } = renderHook(() => useServerAiStatus(aiServers));

    await waitFor(() =>
      expect(result.current.choices).toEqual([
        { server: LICENSED, state: "unusable", reason: "It could not be reached." },
        { server: OPEN, state: "unusable", reason: "It answered 502." },
      ]),
    );
    // The browser's detail is kept for whoever looks at the console
    expect(warn).toHaveBeenCalledWith(
      `Server AI on ${LICENSED}:`,
      `${LICENSED} could not be reached: Failed to fetch`,
    );
    warn.mockRestore();
  });

  it("has nothing to ask, and no recheck, without linked servers", () => {
    const { aiServers } = setUp([]);

    const { result } = renderHook(() => useServerAiStatus(aiServers));

    expect(result.current).toEqual({ choices: [] });
  });
});

describe("besideServerName", () => {
  it("rewrites what this app said about the server, and keeps the server's own words", () => {
    expect(besideServerName(OPEN, `${OPEN} answered 503.`)).toBe("It answered 503.");
    expect(besideServerName(OPEN, `${OPEN} could not be reached.`)).toBe(
      "It could not be reached.",
    );
    expect(besideServerName(OPEN, `${OPEN} sent an answer this app does not understand: bad`)).toBe(
      "It sent an answer this app does not understand: bad",
    );
    expect(besideServerName(OPEN, "Ollama is not reachable.")).toBe("Ollama is not reachable.");
    // Another server's name is not this one's
    expect(besideServerName(OPEN, `${DOWN} answered 503.`)).toBe(`${DOWN} answered 503.`);
  });
});
