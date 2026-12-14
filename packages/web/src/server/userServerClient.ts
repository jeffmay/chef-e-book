import {
  createUserServerApi,
  ServerUrl,
  type PasskeyAuthenticator,
  type ServerTransport,
  type UserId,
  type UserServerApi,
} from "@recipe-book/shared";
import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { type } from "arktype";
import { OAUTH_CLIENT_ID } from "../config.ts";
import {
  creationOptionsFit,
  PasskeyCreationOptions,
  PasskeyRequestOptions,
  requestOptionsFit,
} from "./webauthnOptions.ts";

/**
 * Sends the shared API's requests with `fetch`, including credentials, so the server's HttpOnly
 * cookies travel with every request and page script never sees a token.
 */
export function fetchTransport(base: string): ServerTransport {
  return async ({ method, path, body, headers, signal }) => {
    const sent = {
      ...headers,
      ...(body !== undefined && { "Content-Type": "application/json" }),
    };
    const reply = await fetch(`${base}${path}`, {
      method,
      credentials: "include",
      ...(signal !== undefined && { signal }),
      ...(Object.keys(sent).length > 0 && { headers: sent }),
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    let json: unknown = null;
    try {
      json = await reply.json();
    } catch {
      // A reply with no JSON body (or none at all) is reported by its status alone.
    }
    return { status: reply.status, body: json };
  };
}

/** The user endpoints of a linked server, which is reached at its own address, acting for `userId`. */
export function userServerApi(server: ServerUrl, userId?: UserId): UserServerApi {
  return createUserServerApi({
    server,
    clientId: OAUTH_CLIENT_ID,
    transport: fetchTransport(server),
    ...(userId !== undefined && { userId }),
  });
}

/** This browser's passkeys, through `navigator.credentials`. The server's options are checked first. */
export const browserPasskeys: PasskeyAuthenticator = {
  create: (options) => {
    const checked = PasskeyCreationOptions.type(options);
    if (checked instanceof type.errors) {
      return Promise.reject(
        new Error(`The server's passkey options are not valid: ${checked.summary}`),
      );
    }
    return startRegistration({ optionsJSON: creationOptionsFit(checked) });
  },
  get: (options) => {
    const checked = PasskeyRequestOptions.type(options);
    if (checked instanceof type.errors) {
      return Promise.reject(
        new Error(`The server's passkey options are not valid: ${checked.summary}`),
      );
    }
    return startAuthentication({ optionsJSON: requestOptionsFit(checked) });
  },
};

const Metadata = type({ issuer: ServerUrl.type });

/**
 * Finds the server at an address someone typed: its OAuth metadata names the address it signs
 * tokens as (`issuer`), which is the one the account links. Returns a message when it cannot.
 */
export async function discoverServer(
  address: string,
): Promise<{ ok: true; server: ServerUrl } | { ok: false; message: string }> {
  const typed = ServerUrl.type(address.trim());
  if (typed instanceof type.errors) {
    return { ok: false, message: "Enter the server's address, such as https://sync.example.com." };
  }
  try {
    const reply = await fetch(`${typed}/.well-known/oauth-authorization-server`);
    const metadata = Metadata(await reply.json());
    if (!reply.ok || metadata instanceof type.errors) {
      return { ok: false, message: `${typed} is not a recipe book server.` };
    }
    return { ok: true, server: metadata.issuer };
  } catch {
    return { ok: false, message: `${typed} could not be reached.` };
  }
}
