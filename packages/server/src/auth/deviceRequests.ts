import {
  addDeviceRequest,
  checkNewDeviceRequest,
  Companion,
  DeviceRequest,
  liveDeviceRequests,
  type ReadableDeviceRequest,
  type UserAccount,
  type UserId,
} from "@recipe-book/shared";
import { type } from "arktype";
import type { ReadonlyDeep } from "type-fest";
import type { DocumentStore } from "../storage/types.ts";
import { createMemoryCoordination } from "../coordination/coordination.ts";
import type { KeyedLock } from "../coordination/keyedLock.ts";
import { hashedKey, loadJson, saveJson } from "./storeKeys.ts";

const StoredRequests = Companion("StoredRequests", type({ requests: DeviceRequest.type.array() }));

/**
 * Requests from new devices to join a user's account (in `auth_state`, one list per user). A
 * request is signed by the key it asks to add. It is shown to the user's other devices until one
 * of them signs `add_device` for it (then it is dropped), it is removed, or it expires. The rules
 * (`DEVICE_REQUEST_TTL_MS`, `MAX_DEVICE_REQUESTS`, what is refused) are the shared ones in
 * `@recipe-book/shared`, which the web tests' fake server uses too.
 */
export class DeviceRequestStore {
  private readonly store: DocumentStore;
  private readonly now: () => number;
  private readonly locks: KeyedLock;

  constructor(
    store: DocumentStore,
    now: () => number = Date.now,
    locks: KeyedLock = createMemoryCoordination(now).locks("device-requests"),
  ) {
    this.locks = locks;
    this.store = store;
    this.now = now;
  }

  private key(userId: UserId): string {
    return hashedKey("device-requests", userId);
  }

  /** The stored requests that still read, verify and have not expired, oldest first. */
  private async load(userId: UserId): Promise<ReadableDeviceRequest[]> {
    const stored = StoredRequests.type(await loadJson(this.store, this.key(userId)));
    if (stored instanceof type.errors) return [];
    return liveDeviceRequests(stored.requests, this.now());
  }

  private async save(userId: UserId, requests: readonly ReadableDeviceRequest[]): Promise<void> {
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
    const checked = checkNewDeviceRequest(userId, account, request);
    if (!checked.ok) return checked;
    await this.locks.run(userId, async () => {
      await this.save(userId, addDeviceRequest(await this.load(userId), checked.readable));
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

  /** Every request still waiting for `userId`, with what each reads as, oldest first. */
  async readable(userId: UserId): Promise<ReadableDeviceRequest[]> {
    return this.locks.run(userId, () => this.load(userId));
  }

  /** Forgets every request for `userId` (the user was removed from this server). */
  async clear(userId: UserId): Promise<void> {
    await this.locks.run(userId, () => this.store.delete(this.key(userId)));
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
