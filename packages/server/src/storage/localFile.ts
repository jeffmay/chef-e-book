import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Companion } from "@recipe-book/shared";
import { type } from "arktype";
import { assertSafeKey, type DocumentStore } from "./types.ts";

/** The `code` a Node file system error carries (`EEXIST`, `ENOENT`, …). */
const FileSystemError = Companion("FileSystemError", type({ code: "string" }));

export class LocalFileStore implements DocumentStore {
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
