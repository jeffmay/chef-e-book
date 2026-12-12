import {
  Companion,
  DeviceRequest,
  readDeviceRequest,
  type DeviceRequestPayload,
  type UserAccount,
  type UserId,
} from "@recipe-book/shared";
import { type } from "arktype";
import type { ReadonlyDeep } from "type-fest";
import type { DocumentStore } from "../storage/types.ts";
import { KeyedMutex } from "./keyedMutex.ts";
import { hashedKey, loadJson, saveJson } from "./storeKeys.ts";

/** How long a request waits for a device on the account to approve it. */
export const DEVICE_REQUEST_TTL_MS = 7 * 24 * 60 * 60_000;
/** The most requests one user can have waiting; the oldest goes when another comes. */
export const MAX_DEVICE_REQUESTS = 10;

const StoredRequests = Companion("StoredRequests", type({ requests: DeviceRequest.type.array() }));

type Readable = { request: DeviceRequest; payload: DeviceRequestPayload };

/**
 * Requests from new devices to join a user's account (in `auth_state`, one list per user). A
 * request is signed by the key it asks to add. It is shown to the user's other devices until one
 * of them signs `add_device` for it (then it is dropped), it is removed, or it expires.
 */
export class DeviceRequestStore {
  private readonly store: DocumentStore;
  private readonly now: () => number;
  private readonly locks = new KeyedMutex();

  constructor(store: DocumentStore, now: () => number = Date.now) {
    this.store = store;
    this.now = now;
  }

  private key(userId: UserId): string {
    return hashedKey("device-requests", userId);
  }

  /** The stored requests that still read, verify and have not expired, oldest first. */
  private async load(userId: UserId): Promise<Readable[]> {
    const stored = StoredRequests.type(await loadJson(this.store, this.key(userId)));
    if (stored instanceof type.errors) return [];
    const cutoff = this.now() - DEVICE_REQUEST_TTL_MS;
    const readable: Readable[] = [];
    for (const request of stored.requests) {
      const payload = readDeviceRequest(request);
      if (typeof payload !== "string" && payload.requested_at > cutoff) {
        readable.push({ request, payload });
      }
    }
    return readable;
  }

  private async save(userId: UserId, requests: readonly Readable[]): Promise<void> {
    await saveJson(this.store, this.key(userId), {
      requests: requests.map((r) => r.request),
    });
  }

  /**
   * Adds a request (replacing an earlier one from the same device). Returns why it was refused:
   * it does not verify, it is for another user, or the device is already on the account.
   */
  async add(
    userId: UserId,
    account: ReadonlyDeep<UserAccount>,
    request: ReadonlyDeep<DeviceRequest>,
  ): Promise<{ ok: true } | { ok: false; status: number; reason: string }> {
    const payload = readDeviceRequest(request);
    if (typeof payload === "string") return { ok: false, status: 400, reason: payload };
    if (payload.user_id !== userId) {
      return { ok: false, status: 403, reason: "This request is for another user." };
    }
    const deviceId = payload.device.device_id;
    if (account.devices.some((d) => d.device_id === deviceId)) {
      return { ok: false, status: 409, reason: "This device is already on the account." };
    }
    await this.locks.run(userId, async () => {
      const kept = (await this.load(userId)).filter((r) => r.payload.device.device_id !== deviceId);
      kept.push({ request: { ...request }, payload });
      await this.save(userId, kept.slice(-MAX_DEVICE_REQUESTS));
    });
    return { ok: true };
  }

  /** The requests still waiting: dropping any whose device the account now has. */
  async waiting(userId: UserId, account: ReadonlyDeep<UserAccount>): Promise<DeviceRequest[]> {
    return this.locks.run(userId, async () => {
      const onAccount = new Set(account.devices.map((d) => d.device_id));
      const all = await this.load(userId);
      const waiting = all.filter((r) => !onAccount.has(r.payload.device.device_id));
      if (waiting.length !== all.length) await this.save(userId, waiting);
      return waiting.map((r) => r.request);
    });
  }

  /** Removes the request from `deviceId` (declined by a device on the account, or withdrawn). */
  async remove(userId: UserId, deviceId: string): Promise<boolean> {
    return this.locks.run(userId, async () => {
      const all = await this.load(userId);
      const kept = all.filter((r) => r.payload.device.device_id !== deviceId);
      if (kept.length === all.length) return false;
      await this.save(userId, kept);
      return true;
    });
  }
}
