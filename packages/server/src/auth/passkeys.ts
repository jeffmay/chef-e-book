import {
  fromBase64Url,
  Passkey,
  toBase64Url,
  type ServerUrl,
  type UserAccount,
  type UserId,
} from "@recipe-book/shared";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { createHash } from "node:crypto";
import { decodeCredentialPublicKey, cose } from "@simplewebauthn/server/helpers";
import type { ReadonlyDeep } from "type-fest";

/** EdDSA, ES256, RS256: what authenticators offer today. ML-DSA passkeys are not yet available. */
export const PASSKEY_ALGORITHMS = [-8, -7, -257];

export type RelyingParty = {
  /** The web app's domain, which passkeys are scoped to. */
  id: string;
  name: string;
  /** The web app's origins, which ceremonies must come from. */
  origins: readonly string[];
};

const encoder = new TextEncoder();

function userHandleBytes(userId: UserId, server: ServerUrl) {
  return new Uint8Array(createHash("sha256").update(`${server}\n${userId}`).digest());
}

/**
 * Whether a passkey's user handle is this user's, for this server.
 *
 * Every server shares the web app's relying party id, and an authenticator keeps one discoverable
 * passkey per relying party and user handle. So each server has its own handle: joining a second one
 * adds a passkey instead of replacing the first. Passkeys made before this carry the bytes of the
 * user's id, and are still accepted.
 */
export function isUserHandle(handle: string, userId: UserId, server: ServerUrl): boolean {
  return (
    handle === toBase64Url(userHandleBytes(userId, server)) ||
    handle === toBase64Url(encoder.encode(userId))
  );
}

function descriptors(passkeys: ReadonlyDeep<Passkey[]>, rp: ReadonlyDeep<RelyingParty>) {
  return passkeys
    .filter((p) => p.rp_id === rp.id)
    .map((p) => ({
      id: p.credential_id,
      ...(p.transports !== undefined ? { transports: [...p.transports] } : {}),
    }));
}

/**
 * Options for a new passkey for `server`. `registered` are the account's passkeys that server holds:
 * only those are excluded, since an authenticator refuses to make a passkey while it holds an
 * excluded one, and the account also lists the passkeys of every other server.
 */
export async function registrationOptions(
  rp: ReadonlyDeep<RelyingParty>,
  server: ServerUrl,
  account: ReadonlyDeep<UserAccount> & { username: string },
  registered: ReadonlyDeep<Passkey[]>,
): Promise<PublicKeyCredentialCreationOptionsJSON> {
  // Says in the passkey picker which server each of a user's passkeys is for
  const at = server.replace(/^https?:\/\//, "");
  return generateRegistrationOptions({
    rpName: rp.name,
    rpID: rp.id,
    userID: userHandleBytes(account.id, server),
    userName: `${account.username} @ ${at}`,
    userDisplayName: `${account.name} @ ${at}`,
    attestationType: "none",
    excludeCredentials: descriptors(registered, rp),
    authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
    supportedAlgorithmIDs: PASSKEY_ALGORITHMS,
  });
}

export type VerifiedPasskey = { passkey: Passkey; counter: number };

/** Checks a registration response and describes the passkey it created, or `undefined`. */
export async function verifyRegistration(
  rp: ReadonlyDeep<RelyingParty>,
  response: RegistrationResponseJSON,
  expectedChallenge: string,
  name: string,
  now: number,
): Promise<VerifiedPasskey | undefined> {
  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response,
      expectedChallenge,
      expectedOrigin: [...rp.origins],
      expectedRPID: rp.id,
      requireUserVerification: false,
      supportedAlgorithmIDs: PASSKEY_ALGORITHMS,
    });
  } catch {
    return undefined;
  }
  if (!verification.verified) return undefined;
  const { credential } = verification.registrationInfo;
  const algorithm = decodeCredentialPublicKey(credential.publicKey).get(cose.COSEKEYS.alg);
  if (typeof algorithm !== "number") return undefined;
  const passkey = Passkey.type.assert({
    credential_id: credential.id,
    public_key: toBase64Url(credential.publicKey),
    algorithm,
    rp_id: rp.id,
    name,
    ...(credential.transports !== undefined ? { transports: [...credential.transports] } : {}),
    added_at: now,
  });
  return { passkey, counter: credential.counter };
}

/** Options to log in with one of `registered`, or with any passkey when there are none. */
export async function authenticationOptions(
  rp: ReadonlyDeep<RelyingParty>,
  registered: ReadonlyDeep<Passkey[]>,
): Promise<PublicKeyCredentialRequestOptionsJSON> {
  return generateAuthenticationOptions({
    rpID: rp.id,
    userVerification: "preferred",
    allowCredentials: descriptors(registered, rp),
  });
}

/** Checks a login with one of the account's passkeys; returns its new counter, or `undefined`. */
export async function verifyAuthentication(
  rp: ReadonlyDeep<RelyingParty>,
  response: AuthenticationResponseJSON,
  expectedChallenge: string,
  passkey: ReadonlyDeep<Passkey>,
  counter: number,
): Promise<number | undefined> {
  try {
    const verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge,
      expectedOrigin: [...rp.origins],
      expectedRPID: rp.id,
      requireUserVerification: false,
      credential: {
        id: passkey.credential_id,
        publicKey: fromBase64Url(passkey.public_key),
        counter,
        ...(passkey.transports !== undefined ? { transports: [...passkey.transports] } : {}),
      },
    });
    return verification.verified ? verification.authenticationInfo.newCounter : undefined;
  } catch {
    return undefined;
  }
}
