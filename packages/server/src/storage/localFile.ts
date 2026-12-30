import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Companion } from "@recipe-book/shared";
import { type } from "arktype";
import { sha256 } from "@noble/hashes/sha2.js";
import { toBase64Url } from "@recipe-book/shared";
import { assertSafeKey, type DocumentStore, type VersionedBytes } from "./types.ts";

/** The `code` a Node file system error carries (`EEXIST`, `ENOENT`, …). */
const FileSystemError = Companion("FileSystemError", type({ code: "string" }));

/** A file's version is the hash of its bytes: writing the same bytes again is not a change. */
function versionOf(data: Uint8Array): string {
  return toBase64Url(sha256(data));
}

/**
 * Files in a folder, for one server process. `saveIfVersion` is atomic among this process's calls
 * (they queue), not across processes sharing the folder; several instances share Netlify Blobs
 * instead.
 */
export class LocalFileStore implements DocumentStore {
  private versioned: Promise<unknown> = Promise.resolve();
  private readonly dir: string;
  private readonly suffix: string;
  private createDir: Promise<string | undefined | Error>;

  constructor(dir: string, suffix = ".yjs") {
    this.dir = dir;
    this.suffix = suffix;
    this.createDir = mkdir(this.dir, { recursive: true }).catch(
      (e) => new Error(`Could not create directory: ${dir}`, e),
    );
  }

  private pathFor(key: string): string {
    assertSafeKey(key);
    return join(this.dir, `${key}${this.suffix}`);
  }

  async load(bookId: string): Promise<Uint8Array | null> {
    try {
      return await readFile(this.pathFor(bookId));
    } catch {
      return null;
    }
  }

  async loadVersioned(key: string): Promise<VersionedBytes | null> {
    assertSafeKey(key);
    const data = await this.load(key);
    return data === null ? null : { data, version: versionOf(data) };
  }

  async saveIfVersion(key: string, data: Uint8Array, version: string): Promise<boolean> {
    assertSafeKey(key);
    const attempt = this.versioned.then(async () => {
      const current = await this.load(key);
      if (current === null || versionOf(current) !== version) return false;
      await this.save(key, data);
      return true;
    });
    // The next call waits for this one, whether it won, lost or failed
    this.versioned = attempt.catch(() => undefined);
    return attempt;
  }

  async save(bookId: string, data: Uint8Array): Promise<void> {
    const res = await this.createDir;
    if (res instanceof Error) {
      throw res;
    }
    await writeFile(this.pathFor(bookId), data);
  }

  async saveIfAbsent(key: string, data: Uint8Array): Promise<boolean> {
    const res = await this.createDir;
    if (res instanceof Error) {
      throw res;
    }
    try {
      // "wx" creates the file and fails if it exists, in one step the file system makes atomic
      await writeFile(this.pathFor(key), data, { flag: "wx" });
      return true;
    } catch (error) {
      const parsed = FileSystemError.type(error);
      if (!(parsed instanceof type.errors) && parsed.code === "EEXIST") return false;
      throw error;
    }
  }

  async delete(bookId: string): Promise<void> {
    try {
      await unlink(this.pathFor(bookId));
    } catch {
      // ignore if file doesn't exist
    }
  }
}
