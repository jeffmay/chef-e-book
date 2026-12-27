import { Hono } from "hono";
import type { VerifyKeyRing } from "../auth/verifyKeys.ts";

export type WellKnownOptions = {
  ring: () => VerifyKeyRing | Promise<VerifyKeyRing>;
  /** This server's `PUBLIC_URL`. */
  issuer: string;
};

/**
 * Mounted at `/.well-known`:
 * - `/jwks.json`: the public keys this server's access tokens are signed with (ML-DSA-65,
 *   `kty: "AKP"`), so anyone holding a token can check it.
 * - `/oauth-authorization-server` (RFC 8414): where the token endpoint is and what it supports.
 *   There is no browser-redirect `authorization_endpoint`: the user authenticates with a passkey
 *   through the JSON endpoints named under `passkey_*`, which return the authorization code.
 */
export function createWellKnownRoutes(options: WellKnownOptions): Hono {
  const routes = new Hono();
  routes.get("/jwks.json", async (c) => {
    c.header("Cache-Control", "public, max-age=300");
    return c.json((await options.ring()).jwks());
  });
  routes.get("/oauth-authorization-server", (c) => {
    const base = options.issuer;
    c.header("Cache-Control", "public, max-age=300");
    return c.json({
      issuer: base,
      token_endpoint: `${base}/oauth/token`,
      revocation_endpoint: `${base}/oauth/logout`,
      jwks_uri: `${base}/.well-known/jwks.json`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      token_endpoint_auth_signing_alg_values_supported: ["ML-DSA-65"],
      passkey_registration_endpoint: `${base}/auth/register/options`,
      passkey_login_endpoint: `${base}/auth/login/options`,
    });
  });
  return routes;
}
