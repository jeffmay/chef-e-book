import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { ServerUrl } from "../../types/account.ts";
import type { BookAccess } from "../../types/bookAccess.ts";
import { fixedId } from "../../types/ids.ts";
import { UserId } from "../../types/recipeBook.ts";
import {
  checkBookUpdate,
  getBookAccessYmap,
  mirroredRole,
  readAllBookAccessMirrors,
  readBookAccessMirror,
  writeBookAccessMirror,
} from "../bookAccessStore.ts";
import { SERVER_ORIGIN } from "../origins.ts";

const server = ServerUrl.type.assert("https://sync.example.com");
const ada = fixedId(UserId, "ada");
const access: BookAccess = {
  members: { [ada]: { role: "owner", added_at: 1 } },
  requests: {},
  updated_at: 1,
};

function state(doc: Y.Doc): Uint8Array {
  return Y.encodeStateAsUpdate(doc);
}

describe("book access mirror", () => {
  it("writes with the server origin and reads it back", () => {
    const doc = new Y.Doc();
    const origins: unknown[] = [];
    doc.on("afterTransaction", (tr) => origins.push(tr.origin));
    expect(writeBookAccessMirror(doc, server, access)).toBe(true);
    expect(origins).toEqual([SERVER_ORIGIN]);
    expect(readBookAccessMirror(doc, server)).toEqual(access);
    expect(mirroredRole(readBookAccessMirror(doc, server), ada)).toBe("owner");
    expect(readAllBookAccessMirrors(doc).get(server)).toEqual(access);
  });

  it("writes nothing when the list has not changed", () => {
    const doc = new Y.Doc();
    writeBookAccessMirror(doc, server, access);
    expect(writeBookAccessMirror(doc, server, structuredClone(access))).toBe(false);
  });

  it("ignores a malformed mirror", () => {
    const doc = new Y.Doc();
    getBookAccessYmap(doc).set(server, { members: "everyone" });
    expect(readBookAccessMirror(doc, server)).toBeUndefined();
    expect(readAllBookAccessMirrors(doc).size).toBe(0);
  });
});

describe("checkBookUpdate", () => {
  it("lets writers change content and reports whether anything changed", () => {
    const base = new Y.Doc();
    base.getText("t").insert(0, "a");
    const edited = new Y.Doc();
    Y.applyUpdate(edited, state(base));
    edited.getText("t").insert(1, "b");
    expect(checkBookUpdate(state(base), state(edited), "editor")).toEqual({
      ok: true,
      changed: true,
    });
    expect(checkBookUpdate(state(base), state(base), "editor")).toEqual({
      ok: true,
      changed: false,
    });
  });

  it("refuses a viewer's insertions and deletions, but not a repeat of what is there", () => {
    const base = new Y.Doc();
    base.getText("t").insert(0, "abc");
    const inserted = new Y.Doc();
    Y.applyUpdate(inserted, state(base));
    inserted.getText("t").insert(0, "x");
    const deleted = new Y.Doc();
    Y.applyUpdate(deleted, state(base));
    deleted.getText("t").delete(0, 1);
    expect(checkBookUpdate(state(base), state(inserted), "viewer")).toMatchObject({
      ok: false,
      status: 403,
    });
    expect(checkBookUpdate(state(base), state(deleted), "viewer")).toMatchObject({
      ok: false,
      status: 403,
    });
    expect(checkBookUpdate(state(base), state(base), "viewer")).toEqual({
      ok: true,
      changed: false,
    });
  });

  it("refuses anyone's change to the mirror", () => {
    const base = new Y.Doc();
    writeBookAccessMirror(base, server, access);
    const forged = new Y.Doc();
    Y.applyUpdate(forged, state(base));
    getBookAccessYmap(forged).set(server, { ...access, members: {} });
    expect(checkBookUpdate(state(base), state(forged), "owner")).toEqual({
      ok: false,
      status: 403,
      reason: "only the server may change who has access",
    });
  });

  it("refuses an update that cannot be applied", () => {
    expect(checkBookUpdate(null, new Uint8Array([255, 255, 255]), "owner")).toMatchObject({
      ok: false,
      status: 400,
    });
  });
});
