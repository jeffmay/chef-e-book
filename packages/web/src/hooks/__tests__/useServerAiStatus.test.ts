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

/**
 * Ada logged in on each of `servers`, licensed on `LICENSED` only, and the AI on each, with AI
 * requests going to `active`.
 */
function setUp(servers: readonly ServerUrl[], active: ServerUrl | undefined = servers[0]) {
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
    active,
    reconnections: 0,
    reportFailure: () => {},
    aiFor: (server) => {
      const ai = ais.get(server);
      if (ai === undefined) throw new Error(`No fake for ${server}`);
      return ai;
    },
  };
  return { fakes, aiServers };
}

/** What the hook says once the server has answered. */
async function answerFor(aiServers: AiServers) {
  const { result } = renderHook(() => useServerAiStatus(aiServers));
  await waitFor(() => expect(result.current.choice?.state).not.toBe("checking"));
  return result.current.choice;
}

describe("useServerAiStatus", () => {
  it("says the server AI requests go to can run AI, under which license", async () => {
    const { aiServers } = setUp([UNLICENSED, LICENSED], LICENSED);

    const { result } = renderHook(() => useServerAiStatus(aiServers));

    expect(result.current.choice).toEqual({ server: LICENSED, state: "checking" });
    await waitFor(() =>
      expect(result.current.choice).toEqual(
        expect.objectContaining({
          server: LICENSED,
          state: "ready",
          license: "unlimited (ada)",
          status: expect.objectContaining({ jobs: true, license_required: true }),
        }),
      ),
    );
  });

  it("says why a server cannot run AI for the user", async () => {
    await expect(answerFor(setUp([UNLICENSED]).aiServers)).resolves.toEqual({
      server: UNLICENSED,
      state: "unusable",
      reason: "You have no Server AI license there. Ask for one on the Servers page.",
    });
    await expect(answerFor(setUp([OPEN]).aiServers)).resolves.toEqual(
      expect.objectContaining({ server: OPEN, state: "ready", license: null }),
    );
    await expect(answerFor(setUp([DOWN]).aiServers)).resolves.toEqual({
      server: DOWN,
      state: "unusable",
      reason: "Ollama is not reachable.",
    });
  });

  it("asks again on recheck", async () => {
    const { fakes, aiServers } = setUp([UNLICENSED]);
    const { result } = renderHook(() => useServerAiStatus(aiServers));
    await waitFor(() => expect(result.current.choice?.state).toBe("unusable"));

    fakes.get(UNLICENSED)?.grantLicense(ADA, "ada");
    act(() => result.current.recheck?.());

    expect(result.current.choice?.state).toBe("checking");
    await waitFor(() => expect(result.current.choice?.state).toBe("ready"));
  });

  it("asks again when the server comes back, and when another is chosen", async () => {
    const { fakes, aiServers } = setUp([UNLICENSED, OPEN]);
    const { result, rerender } = renderHook((given: AiServers) => useServerAiStatus(given), {
      initialProps: aiServers,
    });
    await waitFor(() => expect(result.current.choice?.state).toBe("unusable"));

    fakes.get(UNLICENSED)?.grantLicense(ADA, "ada");
    rerender({ ...aiServers, reconnections: 1 });
    await waitFor(() => expect(result.current.choice?.state).toBe("ready"));

    rerender({ ...aiServers, reconnections: 1, active: OPEN });
    expect(result.current.choice).toEqual({ server: OPEN, state: "checking" });
    await waitFor(() => expect(result.current.choice?.state).toBe("ready"));
  });

  it("says a logged-out server needs a login", async () => {
    const { fakes, aiServers } = setUp([LICENSED]);
    const fake = fakes.get(LICENSED);
    if (fake === undefined) throw new Error("No fake");
    fake.state.session = null;

    await expect(answerFor(aiServers)).resolves.toEqual({
      server: LICENSED,
      state: "unusable",
      reason: "Log in to it again from the Servers menu to use its AI.",
    });
  });

  it("says why it could not ask, without naming the server again", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const unreachable = setUp([LICENSED]);
    const failing = setUp([OPEN]);
    const down = unreachable.fakes.get(LICENSED);
    const broken = failing.fakes.get(OPEN);
    if (down === undefined || broken === undefined) throw new Error("No fake");
    vi.spyOn(down.api, "aiStatus").mockResolvedValue({
      ok: false,
      status: 0,
      error: `${LICENSED} could not be reached: Failed to fetch`,
    });
    vi.spyOn(broken.api, "aiStatus").mockResolvedValue({
      ok: false,
      status: 502,
      error: `${OPEN} answered 502.`,
    });

    await expect(answerFor(unreachable.aiServers)).resolves.toEqual({
      server: LICENSED,
      state: "unusable",
      reason: "It could not be reached.",
    });
    await expect(answerFor(failing.aiServers)).resolves.toEqual({
      server: OPEN,
      state: "unusable",
      reason: "It answered 502.",
    });
    // The browser's detail is kept for whoever looks at the console
    expect(warn).toHaveBeenCalledWith(
      `Server AI on ${LICENSED}:`,
      `${LICENSED} could not be reached: Failed to fetch`,
    );
    warn.mockRestore();
  });

  it("has nothing to ask, and no recheck, without a server for AI", () => {
    for (const { aiServers } of [setUp([]), setUp([OPEN])]) {
      const none = { ...aiServers, active: undefined };
      const { result } = renderHook(() => useServerAiStatus(none));

      expect(result.current).toEqual({ choice: null });
    }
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
