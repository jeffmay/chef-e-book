import type { Passkey } from "@recipe-book/shared";
import { fixedId, UserId } from "@recipe-book/shared";
import { describe, expect, it } from "vitest";
import { AuthorizationCodeCodec } from "../oauth.ts";
import {
  LoginChallengeCodec,
  PendingRegistrationCodec,
  type PendingRegistration,
} from "../services.ts";

const userId = fixedId(UserId, "codec-user");
const pkce = {
  client_id: "web",
  code_challenge: "c".repeat(43),
  code_challenge_method: "S256",
} as const satisfies PendingRegistration["pkce"];

const passkey = {
  credential_id: "credId1",
  public_key: "pubKey12",
  algorithm: -7,
  rp_id: "localhost",
  name: "Passkey",
  added_at: 1,
} as const satisfies Passkey;

describe("PendingRegistrationCodec", () => {
  it("round-trips the document's bytes", () => {
    const registration = {
      user_id: userId,
      state: Uint8Array.from([0, 1, 2, 250, 251, 255]),
      challenge: "challenge",
      pkce,
      existing_user: false,
    } as const satisfies PendingRegistration;
    const decoded = PendingRegistrationCodec.decode(PendingRegistrationCodec.encode(registration));
    expect(decoded).toEqual(registration);
    expect(decoded?.state).toBeInstanceOf(Uint8Array);
  });

  it("round-trips a verified passkey", () => {
    const registration = {
      user_id: userId,
      state: new Uint8Array(),
      challenge: "challenge",
      pkce,
      existing_user: true,
      verified: { passkey, counter: 7 },
    } as const satisfies PendingRegistration;
    expect(PendingRegistrationCodec.decode(PendingRegistrationCodec.encode(registration))).toEqual(
      registration,
    );
  });

  it("reads garbage as undefined", () => {
    expect(PendingRegistrationCodec.decode("not json")).toBeUndefined();
    expect(PendingRegistrationCodec.decode("{}")).toBeUndefined();
    expect(
      PendingRegistrationCodec.decode(
        JSON.stringify({
          user_id: userId,
          state: "a+b",
          challenge: "c",
          pkce,
          existing_user: true,
        }),
      ),
    ).toBeUndefined();
  });
});

describe("AuthorizationCodeCodec", () => {
  it("round-trips a code", () => {
    const code = { user_id: userId, client_id: "web", code_challenge: "c".repeat(43) };
    expect(AuthorizationCodeCodec.decode(AuthorizationCodeCodec.encode(code))).toEqual(code);
  });

  it("reads garbage as undefined", () => {
    expect(AuthorizationCodeCodec.decode("")).toBeUndefined();
    expect(AuthorizationCodeCodec.decode('{"user_id":1}')).toBeUndefined();
  });
});

describe("LoginChallengeCodec", () => {
  it("round-trips a challenge", () => {
    const login = { challenge: "abc" };
    expect(LoginChallengeCodec.decode(LoginChallengeCodec.encode(login))).toEqual(login);
  });

  it("reads garbage as undefined", () => {
    expect(LoginChallengeCodec.decode("[1]")).toBeUndefined();
    expect(LoginChallengeCodec.decode('{"challenge":""}')).toBeUndefined();
  });
});
