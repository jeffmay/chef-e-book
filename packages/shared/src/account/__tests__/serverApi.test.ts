import { describe, expect, it } from "vitest";
import { ServerUrl } from "../../types/account.ts";
import { fixedId } from "../../types/ids.ts";
import { AccessRequestId } from "../../types/bookAccess.ts";
import { RecipeBookId, UserId } from "../../types/recipeBook.ts";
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

  it("passes on a refusal's code, and drops one it does not know", async () => {
    const { api } = scripted([
      { status: 409, body: { error: "known", code: "user_exists" } },
      { status: 409, body: { error: "other", code: "something_new" } },
    ]);
    expect(await api.loginOptions({})).toEqual({
      ok: false,
      status: 409,
      error: "known",
      code: "user_exists",
    });
    expect(await api.loginOptions({})).toEqual({ ok: false, status: 409, error: "other" });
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

describe("createUserServerApi — books", () => {
  const BOOK = fixedId(RecipeBookId, "family");

  it("syncs a book, sending the update only when there is one", async () => {
    const { api, sent } = scripted([
      { status: 200, body: { update: "AAAA", role: "owner" } },
      { status: 200, body: { update: "AAAA", role: "viewer" } },
    ]);
    expect(await api.syncBook(BOOK, "AQI")).toEqual({
      ok: true,
      value: { update: "AAAA", role: "owner" },
    });
    await api.syncBook(BOOK);
    expect(sent.map((r) => [r.method, r.path, r.body])).toEqual([
      ["POST", "/sync", { book_id: BOOK, update: "AQI" }],
      ["POST", "/sync", { book_id: BOOK }],
    ]);
  });

  it("refuses a sync answer with an unknown role", async () => {
    const { api } = scripted([{ status: 200, body: { update: "AAAA", role: "admin" } }]);
    expect(await api.syncBook(BOOK)).toMatchObject({ ok: false, status: 200 });
  });

  it("asks for a role and reads back the request", async () => {
    const request = {
      id: fixedId(AccessRequestId, "req-1"),
      user_id: ME.user_id,
      user_name: "Ada",
      role: "editor",
      requested_at: 5,
    };
    const { api, sent } = scripted([{ status: 201, body: request }]);
    expect(await api.requestRole(BOOK, "editor")).toMatchObject({ ok: true, value: request });
    expect(sent[0]).toMatchObject({
      method: "POST",
      path: `/books/${BOOK}/requests`,
      body: { role: "editor" },
    });
  });

  it("approves with or without a role, and declines", async () => {
    const id = fixedId(AccessRequestId, "req-1");
    const { api, sent } = scripted([
      { status: 200, body: {} },
      { status: 200, body: {} },
      { status: 200, body: {} },
    ]);
    expect(await api.approveRequest(BOOK, id)).toEqual({ ok: true, value: null });
    await api.approveRequest(BOOK, id, "viewer");
    await api.declineRequest(BOOK, id);
    expect(sent.map((r) => [r.method, r.path, r.body])).toEqual([
      ["POST", `/books/${BOOK}/requests/${id}/approve`, {}],
      ["POST", `/books/${BOOK}/requests/${id}/approve`, { role: "viewer" }],
      ["DELETE", `/books/${BOOK}/requests/${id}`, undefined],
    ]);
  });

  it("lists books, owners and access", async () => {
    const { api } = scripted([
      { status: 200, body: { books: [{ book_id: BOOK, role: "owner", name: null }] } },
      { status: 200, body: { owners: [ME] } },
      {
        status: 200,
        body: { members: [{ ...ME, role: "owner", added_at: 1 }], requests: [] },
      },
    ]);
    expect(await api.listBooks()).toMatchObject({ ok: true });
    expect(await api.bookOwners(BOOK)).toMatchObject({ ok: true, value: { owners: [ME] } });
    expect(await api.bookAccess(BOOK)).toMatchObject({
      ok: true,
      value: { members: [{ user_id: ME.user_id, role: "owner" }] },
    });
  });

  describe("AI steps", () => {
    const ORGANIZE = { items: [{ id: "a", name: "Cheddar", candidates: [] }] };
    const ANSWER = { suggestions: [{ item_id: "a", decision: "existing", parent_id: "c" }] };
    const QUEUED = { status: 202, body: { request_id: "r1", state: "queued" } };
    const poll = (body: unknown, status = 200) => ({ status, body });

    function queued(replies: { status: number; body: unknown }[]) {
      const sent: Parameters<ServerTransport>[0][] = [];
      const transport: ServerTransport = async (request) => {
        sent.push(request);
        const reply = replies.shift();
        if (reply === undefined) throw new Error("no more replies");
        return reply;
      };
      return {
        sent,
        api: createUserServerApi({ server: SERVER, clientId: "chefe-web", transport, aiPollMs: 1 }),
      };
    }

    it("takes a synchronous answer as it is, asking nothing more", async () => {
      const { api, sent } = queued([{ status: 200, body: ANSWER }]);

      expect(await api.organizeIngredients(ORGANIZE)).toEqual({ ok: true, value: ANSWER });
      expect(sent.map((request) => request.path)).toEqual(["/ai/organize-ingredients"]);
    });

    it("tells which worker's machine a queued request is waiting to start", async () => {
      const { api } = queued([
        QUEUED,
        poll({ id: "r1", state: "queued", waking: "attic" }),
        poll({ id: "r1", state: "queued", waking: "attic" }),
        poll({ id: "r1", state: "queued", waking: "cellar" }),
        poll({ id: "r1", state: "running" }),
        poll({ id: "r1", state: "done", answer: ANSWER }),
      ]);
      const states: [string, string | undefined][] = [];

      await api.organizeIngredients(ORGANIZE, undefined, (state, waking) =>
        states.push([state, waking]),
      );

      expect(states).toEqual([
        ["queued", undefined],
        ["queued", "attic"],
        ["queued", "cellar"],
        ["running", undefined],
      ]);
    });

    it("waits for a queued request, telling where it is, and answers with what the worker made", async () => {
      const { api, sent } = queued([
        QUEUED,
        poll({ id: "r1", state: "queued" }),
        poll({ id: "r1", state: "running" }),
        poll({ id: "r1", state: "running" }),
        poll({ id: "r1", state: "done", answer: ANSWER }),
      ]);
      const states: string[] = [];

      const result = await api.organizeIngredients(ORGANIZE, undefined, (state) =>
        states.push(state),
      );

      expect(result).toEqual({ ok: true, value: ANSWER });
      expect(states).toEqual(["queued", "running"]);
      expect(sent.map((request) => `${request.method} ${request.path}`)).toEqual([
        "POST /ai/organize-ingredients",
        "GET /ai/requests/r1",
        "GET /ai/requests/r1",
        "GET /ai/requests/r1",
        "GET /ai/requests/r1",
      ]);
    });

    it("answers a failed request with the reason and words the server gave", async () => {
      const { api } = queued([
        QUEUED,
        poll({ id: "r1", state: "failed", reason: "paused", error: "An admin paused this job." }),
      ]);

      expect(
        await api.interpretInstructions({ ingredients: [], equipment: [], blocks: [] }),
      ).toEqual({
        ok: false,
        status: 503,
        error: "An admin paused this job.",
        reason: "paused",
      });
    });

    it("carries on after a dropped connection, but gives up after three in a row", async () => {
      const drop = () => Promise.reject(new Error("offline"));
      const replies: (() => Promise<{ status: number; body: unknown }>)[] = [
        async () => QUEUED,
        drop,
        async () => poll({ id: "r1", state: "running" }),
        drop,
        drop,
        drop,
      ];
      const api = createUserServerApi({
        server: SERVER,
        clientId: "chefe-web",
        transport: () => (replies.shift() ?? drop)(),
        aiPollMs: 1,
      });

      const result = await api.organizeIngredients(ORGANIZE);

      expect(result).toMatchObject({ ok: false, status: 0 });
      expect(replies).toEqual([]);
    });

    it("refuses an answer it cannot read, and a request the server no longer knows", async () => {
      const unreadable = queued([QUEUED, poll({ id: "r1", state: "done", answer: { nope: 1 } })]);
      expect(await unreadable.api.organizeIngredients(ORGANIZE)).toMatchObject({
        ok: false,
        status: 200,
      });
      const gone = queued([QUEUED, poll({ error: "You have no such AI request here." }, 404)]);
      expect(await gone.api.organizeIngredients(ORGANIZE)).toMatchObject({
        ok: false,
        status: 404,
      });
    });

    it("stops waiting when told to", async () => {
      const stop = new AbortController();
      const { api, sent } = queued([QUEUED, poll({ id: "r1", state: "queued" })]);

      const waiting = api.organizeIngredients(ORGANIZE, stop.signal);
      stop.abort();

      expect(await waiting).toMatchObject({ ok: false, status: 0 });
      expect(sent.length).toBeLessThanOrEqual(2);
    });
  });
});
