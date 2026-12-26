import { NUDGE_HEADER, nudgeKey, signNudge } from "@recipe-book/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createNudgeHandler, listenForNudges, type NudgeListener } from "../nudgeListener.ts";

const SECRET = "aiw_secret";
const ANSWER = { loaded_models: ["gemma4"], running: [] };

describe("the nudge listener", () => {
  let listener: NudgeListener | undefined;

  afterEach(async () => {
    await listener?.close();
    listener = undefined;
  });

  /** A listening handler that counts its nudges, and a way to call it. */
  async function listen() {
    const nudges: number[] = [];
    const handler = createNudgeHandler({
      secret: SECRET,
      onNudge: () => {
        nudges.push(Date.now());
        return Promise.resolve(ANSWER);
      },
    });
    listener = await listenForNudges(handler, { port: 0, host: "127.0.0.1" });
    const url = `http://127.0.0.1:${listener.port}/`;
    const send = (signature: string | undefined, method = "POST") =>
      fetch(url, {
        method,
        ...(signature !== undefined && { headers: { [NUDGE_HEADER]: signature } }),
      });
    return { nudges, send };
  }

  it("acts on a signed nudge and answers it", async () => {
    const { nudges, send } = await listen();

    const response = await send(signNudge(nudgeKey(SECRET), Date.now()));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(ANSWER);
    expect(nudges).toHaveLength(1);
  });

  it("does nothing for anyone else", async () => {
    const { nudges, send } = await listen();
    const signed = signNudge(nudgeKey(SECRET), Date.now());

    expect((await send(undefined)).status).toBe(401);
    expect((await send(signNudge(nudgeKey("aiw_other"), Date.now()))).status).toBe(401);
    expect((await send(signNudge(nudgeKey(SECRET), 0))).status).toBe(401);
    expect((await send(signed, "GET")).status).toBe(401);
    expect(nudges).toEqual([]);
  });

  it("refuses a port that is taken", async () => {
    await listen();
    const taken = { port: listener?.port ?? 0, host: "127.0.0.1" };

    await expect(listenForNudges(() => Promise.resolve(new Response()), taken)).rejects.toThrow();
  });
});
