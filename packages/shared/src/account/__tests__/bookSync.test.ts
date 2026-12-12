import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { toBase64 } from "../../crypto/base64.ts";
import { ServerUrl } from "../../types/account.ts";
import { fixedId } from "../../types/ids.ts";
import { RecipeBookId, UserId } from "../../types/recipeBook.ts";
import { writeBookAccessMirror } from "../../yjs/bookAccessStore.ts";
import { ensureBookMeta, getBookMeta } from "../../yjs/bookMetaStore.ts";
import { fetchServerBook, syncBookDoc } from "../bookSync.ts";
import { createUserServerApi, type ServerTransport } from "../serverApi.ts";

const SERVER = ServerUrl.type.assert("https://sync.example.com");
const BOOK = fixedId(RecipeBookId, "family");
const ADA = fixedId(UserId, "ada");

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

/** The server's copy of a book named `name`. */
function serverCopy(name: string): string {
  const doc = new Y.Doc();
  ensureBookMeta(doc, { id: BOOK, name }, 1);
  return toBase64(Y.encodeStateAsUpdate(doc));
}

describe("syncBookDoc", () => {
  it("sends the book and applies the server's copy", async () => {
    const { api, sent } = scripted([
      { status: 200, body: { update: serverCopy("From the server"), role: "editor" } },
    ]);
    const doc = new Y.Doc();
    expect(await syncBookDoc({ api, doc, book_id: BOOK, user_id: ADA })).toEqual({
      status: "synced",
      role: "editor",
    });
    expect(sent[0]?.body).toMatchObject({ book_id: BOOK, update: expect.any(String) });
    expect(getBookMeta(doc)?.name).toBe("From the server");
  });

  it("sends nothing when the book says the user is a viewer there", async () => {
    const { api, sent } = scripted([
      { status: 200, body: { update: serverCopy("Family"), role: "viewer" } },
    ]);
    const doc = new Y.Doc();
    writeBookAccessMirror(doc, SERVER, {
      members: { [ADA]: { role: "viewer", added_at: 1 } },
      requests: {},
      updated_at: 1,
    });
    await syncBookDoc({ api, doc, book_id: BOOK, user_id: ADA });
    expect(sent[0]?.body).toEqual({ book_id: BOOK });
  });

  it("asks again without sending after a 403, to tell a viewer from no role", async () => {
    const viewer = scripted([
      { status: 403, body: { error: "viewers cannot change the book" } },
      { status: 200, body: { update: serverCopy("Family"), role: "viewer" } },
    ]);
    expect(
      await syncBookDoc({ api: viewer.api, doc: new Y.Doc(), book_id: BOOK, user_id: ADA }),
    ).toEqual({ status: "synced", role: "viewer" });
    expect(viewer.sent[1]?.body).toEqual({ book_id: BOOK });

    const stranger = scripted([
      { status: 403, body: { error: "not a member" } },
      { status: 403, body: { error: "not a member" } },
    ]);
    expect(
      await syncBookDoc({ api: stranger.api, doc: new Y.Doc(), book_id: BOOK, user_id: ADA }),
    ).toEqual({ status: "no_role" });
  });

  it("tells a refusal from a server that cannot answer", async () => {
    const refused = scripted([{ status: 400, body: { error: "bad book id" } }]);
    expect(
      await syncBookDoc({ api: refused.api, doc: new Y.Doc(), book_id: BOOK, user_id: ADA }),
    ).toEqual({ status: "refused", message: "bad book id" });
    const down = scripted([{ status: 503, body: { error: "busy" } }]);
    expect(
      await syncBookDoc({ api: down.api, doc: new Y.Doc(), book_id: BOOK, user_id: ADA }),
    ).toEqual({ status: "unavailable", message: "busy" });
  });
});

describe("fetchServerBook", () => {
  it("returns the server's copy without sending anything", async () => {
    const { api, sent } = scripted([
      { status: 200, body: { update: serverCopy("Family"), role: "owner" } },
    ]);
    const fetched = await fetchServerBook(api, BOOK);
    if (!fetched.ok) throw new Error(fetched.message);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, fetched.update);
    expect(getBookMeta(doc)?.name).toBe("Family");
    expect(sent[0]?.body).toEqual({ book_id: BOOK });
  });

  it("explains a 403", async () => {
    const { api } = scripted([{ status: 403, body: { error: "no" } }]);
    expect(await fetchServerBook(api, BOOK)).toEqual({
      ok: false,
      message: "You have no role on this book there.",
    });
  });
});
