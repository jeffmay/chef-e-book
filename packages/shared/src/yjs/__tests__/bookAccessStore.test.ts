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
const access = {
  members: { [ada]: { role: "owner", added_at: 1 } },
  requests: {},
  updated_at: 1,
} as const satisfies BookAccess;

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
    expect(checkBookUpdate(state(base), state(edited), "editor", server)).toEqual({
      ok: true,
      changed: true,
    });
    expect(checkBookUpdate(state(base), state(base), "editor", server)).toEqual({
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
    expect(checkBookUpdate(state(base), state(inserted), "viewer", server)).toMatchObject({
      ok: false,
      status: 403,
    });
    expect(checkBookUpdate(state(base), state(deleted), "viewer", server)).toMatchObject({
      ok: false,
      status: 403,
    });
    expect(checkBookUpdate(state(base), state(base), "viewer", server)).toEqual({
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
    expect(checkBookUpdate(state(base), state(forged), "owner", server)).toEqual({
      ok: false,
      status: 403,
      reason: "only the server may change who has access",
    });
  });

  it("lets another server's mirror through, which this server cannot vouch for", () => {
    const other = ServerUrl.type.assert("https://other.example.com");
    // Each server writes its own mirror; the device's copy of the book holds both.
    const here = new Y.Doc();
    writeBookAccessMirror(here, server, access);
    const there = new Y.Doc();
    writeBookAccessMirror(there, other, access);
    const device = new Y.Doc();
    Y.applyUpdate(device, state(here));
    Y.applyUpdate(device, state(there));

    expect(checkBookUpdate(state(here), state(device), "editor", server)).toEqual({
      ok: true,
      changed: true,
    });
    expect(checkBookUpdate(state(there), state(device), "editor", other)).toEqual({
      ok: true,
      changed: true,
    });
    // But a client may not write a server's mirror for it.
    expect(checkBookUpdate(null, state(there), "owner", other)).toMatchObject({
      ok: false,
      status: 403,
    });
  });

  it("refuses an update that cannot be applied", () => {
    expect(checkBookUpdate(null, new Uint8Array([255, 255, 255]), "owner", server)).toMatchObject({
      ok: false,
      status: 400,
    });
  });
});
