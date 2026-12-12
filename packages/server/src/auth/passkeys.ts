import {
  fromBase64Url,
  Passkey,
  toBase64Url,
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

/** The WebAuthn user handle for a user: the bytes of their id. */
export function userHandle(userId: UserId): string {
  return toBase64Url(encoder.encode(userId));
}

function passkeysFor(account: ReadonlyDeep<UserAccount>, rp: ReadonlyDeep<RelyingParty>) {
  return account.passkeys.filter((p) => p.rp_id === rp.id);
}

export async function registrationOptions(
  rp: ReadonlyDeep<RelyingParty>,
  account: ReadonlyDeep<UserAccount> & { username: string },
): Promise<PublicKeyCredentialCreationOptionsJSON> {
  return generateRegistrationOptions({
    rpName: rp.name,
    rpID: rp.id,
    userID: encoder.encode(account.id),
    userName: account.username,
    userDisplayName: account.name,
    attestationType: "none",
    excludeCredentials: passkeysFor(account, rp).map((p) => ({
      id: p.credential_id,
      ...(p.transports !== undefined ? { transports: [...p.transports] } : {}),
    })),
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

export async function authenticationOptions(
  rp: ReadonlyDeep<RelyingParty>,
  account: ReadonlyDeep<UserAccount> | undefined,
): Promise<PublicKeyCredentialRequestOptionsJSON> {
  return generateAuthenticationOptions({
    rpID: rp.id,
    userVerification: "preferred",
    allowCredentials:
      account === undefined
        ? []
        : passkeysFor(account, rp).map((p) => ({
            id: p.credential_id,
            ...(p.transports !== undefined ? { transports: [...p.transports] } : {}),
          })),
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
