# Users, Authentication and Authorization

The plan for users, servers, and who may read or write a recipe book. It is delivered as a stack of
pull requests (listed at the end); each one updates this document as it lands.

**Terms.** Every "user" in this document is a **book user**: the account a person creates on a
device, with its signed account log, devices, passkeys and book roles. A **server user** is a
separate, per-server account in the admin database that book users can be linked to, for grants,
groups and licenses; see [`server-admin-plan.md`](server-admin-plan.md). In code, `BookUserId` is an
alias of `UserId`.

## Goals

- **Local-first stays local-first.** A person can create a user on a device and use the app with no
  server and no account anywhere. Authentication only exists to keep **different users of the same
  sync server** apart: a server must never hand one user's books to another.
- **A device is a trust boundary.** Everyone logged in on a device is a trusted member of it. They
  can see every book stored on the device, whoever synced it, and can ask for a role on any of
  them. Books are not encrypted at rest on the device.
- **A user may join servers.** Joining needs a **username** and a **passkey**. Email or SMS may be
  added later for recovery or notifications, and will stay optional.
- **Accounts follow the user.** The account is a Yjs document that the client copies to every
  server the user has linked. A change made through one server or device reaches the others.
- **No server can take over an account on another server.** Security-relevant account changes are
  signed by one of the user's **devices** with a post-quantum key (ML-DSA-87), and every server
  (and client) checks the signature before accepting the change.
- **Books have roles.** Each book, on each server, has a map of user id → `owner | editor | viewer`.
  A viewer's writes are rejected. Others ask for a role; any owner can approve.

## Non-goals (for now)

- Email or SMS, account recovery, and notifying an owner of an access request.
- End-to-end encryption of books (a server operator can read the books it stores).
- Sharing an ACL between servers: each server decides access to the books it stores.

## Model

### Ids and names (`packages/shared/src/types/account.ts`)

| Type              | Shape                                                                               |
| ----------------- | ----------------------------------------------------------------------------------- |
| `UserId`          | 12-char nanoid (already existed)                                                    |
| `DeviceId`        | 12-char nanoid, created once per device                                             |
| `ServerUrl`       | `http(s)` origin + path, no trailing slash, query or fragment; normalized on parse  |
| `Username`        | 3–32 of `a-z 0-9 _ . -`, starting with a letter or digit; trimmed, NFKC, lowercased |
| `BookRole`        | `"owner" \| "editor" \| "viewer"`                                                   |
| `AccessRequestId` | 12-char nanoid                                                                      |

### The user account

```ts
UserAccount = {
  id: UserId;
  name: string;
  created_at; updated_at;          // number.epoch
  devices: DeviceKey[];            // the devices allowed to sign account changes
  known_device_ids: DeviceId[];    // derived from `devices`
  short_password_hash?: string;    // argon2id PHC string; unlocks the user on a device
  username?: Username;             // required before linking a server
  servers: ServerUrl[];            // linked servers
  passkeys: Passkey[];             // WebAuthn credentials, for logging in to servers
}
```

The original sketch had `password_hash?`. It is replaced by `passkeys`: servers never hold a
password-equivalent secret, only WebAuthn public keys.

### The account log (`packages/shared/src/account/`)

The account is never stored directly. It is **derived** by replaying an append-only log of signed
changes (`replayAccountLog`), so every replica (each device, each server) computes the same account
from the same log, and none of them can be talked into a change no device signed.

Each entry is `{ entry_id, payload, signature }`:

- `payload` is the exact JSON string that was signed: `{ format: "chefe_account_entry", version: 1,
user_id, device_id, signed_at, change }`. Keeping the signed bytes avoids any canonical-JSON
  question.
- `signature` is ML-DSA-87 over `payload`, with the FIPS 204 context string
  `chefe-account-entry-v1` (domain separation, so a device signature can never be replayed as some
  other kind of signed message).
- `entry_id` is base64url SHA-256 of `payload`, so the same change is recognized wherever it is
  copied.

`change` is one of `create_user` (the genesis, carrying the first device's public key and signed by
it), `rename_user`, `add_device`, `remove_device`, `set_short_password`, `set_username`,
`link_server`, `unlink_server`, `add_passkey`, `remove_passkey`.

Replay rules: entries are taken in Yjs array order, which is the same on every replica once updates
have merged. The first valid entry must be a self-signed `create_user`; every later entry must be
signed by a device that is active at that point. An entry that fails is **rejected and ignored**,
never fatal. A duplicate (the same `entry_id`) is skipped. The last device cannot be removed.

A device's ML-DSA key is generated from a 32-byte seed that never leaves the device (IndexedDB);
its public key is in the log.

### The user document (`packages/shared/src/account/userDoc.ts`)

A `Y.Doc` per user with two roots:

- `account_log` (`Y.Array`) — the signed entries.
- `sync_failures` (`Y.Map`) — an update that could not be made on some server (the username is
  taken there, the server refused a passkey, a book sync was forbidden). It is stored on the user so
  any device synced with any of the user's servers can show it. Failures are not signed: they are
  informational, and any of the user's clients may clear one once it is resolved.

`checkUserDocUpdate(state, update, userId)` is what a server (and a client receiving a server's
copy) runs before accepting an update. It applies the update to a scratch copy and refuses it if
it adds any other root, removes an entry, makes a previously accepted entry invalid, adds an entry
that does not verify, or stores a malformed failure.

### Short password (`packages/shared/src/crypto/shortPassword.ts`)

`short_password_hash` gates switching to a user on a device. It is an argon2id PHC string
(`m=19456 KiB, t=2, p=1`, OWASP's minimum), computed in the browser with `@noble/hashes`.

**Known risk:** the hash travels in the account log, so a server operator (or anyone who obtains a
user document) can attempt an offline guess of a short password. It only unlocks the user _on a
device that already holds their data_, never a server login (that needs the passkey), so the
exposure is limited to someone who also has one of the user's devices.

### Users on a device (web)

Each user on a device has their **own** device id and key, so a user who knows the device cannot
sign another user's account changes. Seeds live in IndexedDB (`chefe-device-keys`), never synced and
not encrypted (as with books, the device is the trust boundary). The short password is checked
against the hash in the account, not a cached flag. Removing a short password needs a new account
change (`clear_short_password`) and is left for later.

### Book roles (`packages/shared/src/types/bookAccess.ts`)

```ts
BookAccess = {
  members: Record<UserId, { role: BookRole; added_at; added_by?: UserId }>;
  requests: Record<AccessRequestId, { id; user_id; user_name; role; requested_at }>;
}
```

- `viewer` may read. `editor` may read and write the book's content. `owner` may also approve
  requests and change roles.
- The **authoritative** `BookAccess` lives on each server, outside the book document. Any writer to a
  Yjs document can edit any map in it, so nothing in a book document can be trusted for access.
- The server **mirrors** its `BookAccess` into the book document's `book_access` map, keyed by its
  `ServerUrl`, so the UI can show members and requests offline. Only servers write that map: a
  client update that changes it is rejected.

## Server

### Tokens (PQC-JWT)

- Access tokens are JWS compact JWTs signed with **ML-DSA-65** (`alg: "ML-DSA-65"`, as in
  draft-ietf-cose-dilithium), verified with the server's key set at `/.well-known/jwks.json`
  (`kty: "AKP"` keys).
- An ML-DSA-65 signature is 3309 bytes, so a token is about 4.6 KB, over the ~4 KB a browser keeps
  per cookie. The token is therefore split across numbered cookies (`chefe_at.0`, `…1`), each
  `HttpOnly; Secure; SameSite=Lax` (`None` when the web app is on another site), and joined on read.
  The refresh token (opaque, rotated on use) is `chefe_rt`, sent only to `/oauth`.
  Non-browser clients may send `Authorization: Bearer`.
- Signing keys are seeds in the server's key store, with a `kid`; rotation adds a key and keeps the
  old public key in the JWKS until its tokens expire.

### Identity provider (OAuth 2)

The server is an OAuth 2 authorization server for its own users: authorization code + PKCE
(`S256`), with passkey login as the way the user authenticates.

1. **Join (register):** the client sends the user document; the server checks it, reserves the
   username, and runs a WebAuthn registration ceremony. The resulting passkey is added to the
   account log **by the device** (signed), not by the server.
2. **Log in:** WebAuthn authentication against the passkeys in the account → an authorization code →
   `/oauth/token` with the PKCE verifier → token cookie.
3. `/oauth/logout` clears the cookies.

### A new device (`packages/shared/src/account/deviceRequest.ts`)

A device the account does not know yet logs in with the passkey (which a passkey provider may have
synced to it), reads the account, and makes its own key. It cannot sign account changes until a
device already on the account approves it, so a passkey alone never gives control of the account:

1. The new device signs a `DeviceRequest` (`user_id`, its `DeviceKey`, `requested_at`) with the key
   it asks to add (FIPS 204 context `chefe-device-request-v1`) and posts it to
   `POST /users/device-requests` with its new session.
2. The user's other devices list `GET /users/device-requests` when they sync. Approving one signs
   `add_device` for exactly that key; once the account syncs back, the server drops the request.
   `DELETE /users/device-requests/:device_id` declines it.
3. The server keeps requests in `auth_state` (one list per user, under a per-user lock), at most 10,
   for a week, and refuses one that does not verify, names another user, or names a device already
   on the account. These rules live in `deviceRequest.ts` (`liveDeviceRequests`,
   `checkNewDeviceRequest`, `addDeviceRequest`), shared by the server and the web tests' fake.

Until then the new device can read the account and use the books on the device, and its profile
says it is waiting for approval.

Passkeys use the algorithms authenticators support today (ES256, EdDSA, RS256). ML-DSA COSE
algorithms are still drafts and no authenticator offers them; the passkey's job ends at the token,
which is PQC-signed.

### Books

- `POST /sync` requires a token. The first user to sync a book to a server becomes its owner there.
  After that a member syncs according to their role; a viewer's update that would change the book is
  rejected with 403; a non-member gets 403.
- `GET /books` lists the books the user has a role on (shown after login).
- `GET /books/:id/owners` names a book's owners to any logged-in user (so a device member can see
  who to ask).
- `POST /books/:id/requests` asks for a role; `POST /books/:id/requests/:request_id/approve` (owner)
  adds the member and removes the request; `DELETE` declines it.
- Each server writes only its own entry in the book's `book_access` mirror, and refuses only a
  change to that entry, so a book synced with two servers carries both.
- In the web app (`useBookServerSync`) a book syncs with the linked servers it is on; a book is put
  on a server only when the user asks, and a book on a server but not on the device can be fetched
  from the book picker. Someone on the device with no role sees the owners and asks for one on
  Book Settings; the owners see the request there (and counted on the menu) and approve it with a
  role, or decline it.

## Pull requests

Status: all 7 are done (the server side, users on a device, linking servers, and book sync).

1. **Shared account model** — ids, `UserAccount`, the signed account log and its replay, the user
   document and its update check, device keys, short password hashing, book roles. This document.
2. **Server tokens** — ML-DSA JWS/JWT, key store, JWKS endpoint.
3. **Book users on the server, and login** — user document storage and sync, username reservation, passkeys,
   OAuth 2 code + PKCE, token cookies, auth middleware.
4. **Server book access** — authoritative ACL store, the `book_access` mirror, authorization on
   `/sync`, viewer write rejection, access requests and approval, `GET /books`.
5. **Web: device users** — create a user on the device (no server), the short password gate,
   device key generation, switching users.
6. **Web: linking servers** — choose a username, register a passkey, log in, sync the user document
   to every linked server, show sync failures, and bring the account to a new device that another
   device approves.
7. **Web: book sync and access** — sync books with servers, list the user's books after login, ask
   for a role, owners approve requests.
