import { describe, expect, it } from "vitest";
import { ServerUrl } from "../../types/account.ts";
import { UserId } from "../../types/recipeBook.ts";
import { createUserServerApi, type ServerTransport } from "../serverApi.ts";

const SERVER = ServerUrl.type.assert("https://sync.example.com");

/** A transport that answers from a list, recording each request. */
function scripted(replies: { status: number; body: unknown }[]) {
  const sent: Parameters<ServerTransport>[0][] = [];
  const transport: ServerTransport = async (request) => {
    sent.push(request);
    const reply = replies.shift();
    if (reply === undefined) throw new Error("no more replies");
    return reply;
  };
  return { sent, api: createUserServerApi({ server: SERVER, clientId: "chefe-web", transport }) };
}

const ME = { user_id: "user-ada----", name: "Ada", username: "ada" };

describe("createUserServerApi", () => {
  it("checks an answer against its schema", async () => {
    const { api } = scripted([{ status: 200, body: { user_id: 3 } }]);
    const result = await api.me();
    expect(result).toMatchObject({ ok: false, status: 200 });
    if (!result.ok) expect(result.error).toContain("does not understand");
  });

  it("passes on the server's reason for a refusal", async () => {
    const { api } = scripted([{ status: 409, body: { error: "taken" } }]);
    expect(await api.loginOptions({})).toEqual({ ok: false, status: 409, error: "taken" });
  });

  it("names the status when the server gives no reason", async () => {
    const { api } = scripted([{ status: 502, body: null }]);
    expect(await api.loginOptions({})).toEqual({
      ok: false,
      status: 502,
      error: `${SERVER} answered 502.`,
    });
  });

  it("reports status 0 when the server cannot be reached", async () => {
    const api = createUserServerApi({
      server: SERVER,
      clientId: "chefe-web",
      transport: () => Promise.reject(new Error("offline")),
    });
    expect(await api.me()).toEqual({
      ok: false,
      status: 0,
      error: `${SERVER} could not be reached: offline`,
    });
  });

  it("refreshes the session once on 401 and tries again", async () => {
    const { api, sent } = scripted([
      { status: 401, body: { error: "expired" } },
      { status: 200, body: {} },
      { status: 200, body: ME },
    ]);
    expect(await api.me()).toEqual({ ok: true, value: ME });
    expect(sent.map((r) => r.path)).toEqual(["/users/me", "/oauth/token", "/users/me"]);
    expect(sent[1]?.body).toEqual({
      grant_type: "refresh_token",
      client_id: "chefe-web",
      delivery: "cookie",
    });
  });

  it("gives back the 401 when the refresh fails too", async () => {
    const { api, sent } = scripted([
      { status: 401, body: { error: "expired" } },
      { status: 400, body: { error: "invalid_grant" } },
    ]);
    expect(await api.syncUser()).toEqual({ ok: false, status: 401, error: "expired" });
    expect(sent).toHaveLength(2);
  });

  it("does not refresh for the passkey ceremonies", async () => {
    const { api, sent } = scripted([{ status: 401, body: { error: "not accepted" } }]);
    expect(
      await api.loginVerify({
        login_id: "x",
        response: {},
        code_challenge: "c",
        code_challenge_method: "S256",
      }),
    ).toMatchObject({ ok: false, status: 401 });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toMatchObject({ client_id: "chefe-web" });
  });

  it("exchanges a code for cookies", async () => {
    const { api, sent } = scripted([{ status: 200, body: { token_type: "Bearer" } }]);
    expect(await api.exchangeCode("code", "verifier")).toEqual({ ok: true, value: null });
    expect(sent[0]).toEqual({
      method: "POST",
      path: "/oauth/token",
      body: {
        grant_type: "authorization_code",
        code: "code",
        code_verifier: "verifier",
        client_id: "chefe-web",
        delivery: "cookie",
      },
    });
  });

  it("names the user it acts for on every request, when given one", async () => {
    const sent: Parameters<ServerTransport>[0][] = [];
    const api = createUserServerApi({
      server: SERVER,
      clientId: "chefe-web",
      userId: UserId.type.assert("user-ada----"),
      transport: async (request) => {
        sent.push(request);
        return { status: 200, body: ME };
      },
    });
    await api.me();
    expect(sent[0]?.headers).toEqual({ "X-Chefe-User": "user-ada----" });
  });

  it("puts the device id in the path to decline a request", async () => {
    const { api, sent } = scripted([{ status: 200, body: {} }]);
    await api.deleteDeviceRequest("dev/1");
    expect(sent[0]).toEqual({ method: "DELETE", path: "/users/device-requests/dev%2F1" });
  });
});
