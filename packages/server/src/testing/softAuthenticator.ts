import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { isoCBOR } from "@simplewebauthn/server/helpers";

function b64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

function sha256(data: Uint8Array | string): Buffer {
  return createHash("sha256").update(data).digest();
}

function u32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
}

const UP = 0x01;
const UV = 0x04;
const AT = 0x40;

/**
 * A passkey authenticator in software, for tests: an ES256 key and "none" attestation, producing
 * the JSON `@simplewebauthn/browser` would send. The server checks it exactly as it would a real one.
 */
export class SoftAuthenticator {
  readonly rpId: string;
  readonly origin: string;
  readonly credentialId: Buffer;
  private readonly privateKey: KeyObject;
  private readonly publicKey: KeyObject;
  counter = 0;

  constructor(rpId: string, origin: string) {
    this.rpId = rpId;
    this.origin = origin;
    this.credentialId = randomBytes(16);
    const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
    this.privateKey = pair.privateKey;
    this.publicKey = pair.publicKey;
  }

  get id(): string {
    return b64url(this.credentialId);
  }

  private clientData(type: string, challenge: string, origin: string): Buffer {
    return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  }

  private coseKey(): Uint8Array {
    const jwk = this.publicKey.export({ format: "jwk" });
    const x = Buffer.from(String(jwk.x), "base64url");
    const y = Buffer.from(String(jwk.y), "base64url");
    return isoCBOR.encode(
      new Map<number, number | Uint8Array>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, new Uint8Array(x)],
        [-3, new Uint8Array(y)],
      ]),
    );
  }

  /** Answers `navigator.credentials.create()` for the given options. */
  register(options: { challenge: string }, origin = this.origin) {
    const credIdLength = Buffer.alloc(2);
    credIdLength.writeUInt16BE(this.credentialId.length);
    const authData = Buffer.concat([
      sha256(this.rpId),
      Buffer.from([UP | UV | AT]),
      u32(this.counter),
      Buffer.alloc(16),
      credIdLength,
      this.credentialId,
      this.coseKey(),
    ]);
    const attestationObject = isoCBOR.encode(
      new Map<string, string | Uint8Array | Map<string, string>>([
        ["fmt", "none"],
        ["attStmt", new Map<string, string>()],
        ["authData", new Uint8Array(authData)],
      ]),
    );
    return {
      id: this.id,
      rawId: this.id,
      type: "public-key" as const,
      response: {
        clientDataJSON: b64url(this.clientData("webauthn.create", options.challenge, origin)),
        attestationObject: b64url(attestationObject),
        transports: ["internal" as const],
      },
      clientExtensionResults: {},
      authenticatorAttachment: "platform" as const,
    };
  }

  /** Answers `navigator.credentials.get()` for the given options. */
  authenticate(options: { challenge: string }, userHandle?: string, origin = this.origin) {
    this.counter += 1;
    const authData = Buffer.concat([sha256(this.rpId), Buffer.from([UP | UV]), u32(this.counter)]);
    const clientDataJSON = this.clientData("webauthn.get", options.challenge, origin);
    const signature = sign(
      "sha256",
      Buffer.concat([authData, sha256(clientDataJSON)]),
      this.privateKey,
    );
    return {
      id: this.id,
      rawId: this.id,
      type: "public-key" as const,
      response: {
        clientDataJSON: b64url(clientDataJSON),
        authenticatorData: b64url(authData),
        signature: b64url(signature),
        ...(userHandle !== undefined ? { userHandle } : {}),
      },
      clientExtensionResults: {},
    };
  }
}

export type KeychainCreationOptions = {
  challenge: string;
  user: { id: string; name: string };
  excludeCredentials?: readonly { id: string }[];
};

export type KeychainRequestOptions = {
  challenge: string;
  allowCredentials?: readonly { id: string }[];
};

/**
 * One device's platform authenticator, keeping what `SoftAuthenticator` leaves out: it holds one
 * discoverable passkey per user handle (a new one for the same handle replaces it), and it refuses
 * to make a passkey when it holds one the server lists to exclude.
 */
export class SoftKeychain {
  private readonly rpId: string;
  private readonly origin: string;
  private readonly held = new Map<string, { name: string; passkey: SoftAuthenticator }>();

  constructor(rpId: string, origin: string) {
    this.rpId = rpId;
    this.origin = origin;
  }

  /** The names a passkey picker would show. */
  get names(): string[] {
    return [...this.held.values()].map((entry) => entry.name);
  }

  register(options: KeychainCreationOptions) {
    const excluded = new Set((options.excludeCredentials ?? []).map((c) => c.id));
    if ([...this.held.values()].some((entry) => excluded.has(entry.passkey.id))) {
      const error = new Error("The authenticator was previously registered");
      error.name = "InvalidStateError";
      throw error;
    }
    const passkey = new SoftAuthenticator(this.rpId, this.origin);
    this.held.set(options.user.id, { name: options.user.name, passkey });
    return passkey.register(options);
  }

  /** Uses a passkey the options allow; with no list, `pick` chooses one as a person would. */
  authenticate(options: KeychainRequestOptions, pick?: (name: string) => boolean) {
    const allowed = new Set((options.allowCredentials ?? []).map((c) => c.id));
    const found = [...this.held.entries()].find(([, entry]) =>
      allowed.size > 0 ? allowed.has(entry.passkey.id) : (pick?.(entry.name) ?? true),
    );
    if (found === undefined) throw new Error("No passkey on this device fits");
    const [handle, entry] = found;
    return entry.passkey.authenticate(options, handle);
  }
}
