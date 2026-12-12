import { Router, type Request, type Response } from "express";
import type { SigningKeyRing } from "../auth/signingKeys.ts";

export type WellKnownOptions = {
  ring: () => SigningKeyRing;
  /** This server's `PUBLIC_URL`. */
  issuer: string;
};

/**
 * - `/.well-known/jwks.json`: the public keys this server's access tokens are signed with
 *   (ML-DSA-65, `kty: "AKP"`), so anyone holding a token can check it.
 * - `/.well-known/oauth-authorization-server` (RFC 8414): where the token endpoint is and what it
 *   supports. There is no browser-redirect `authorization_endpoint`: the user authenticates with a
 *   passkey through the JSON endpoints named under `passkey_*`, which return the authorization code.
 */
export function createWellKnownRouter(options: WellKnownOptions): Router {
  const router = Router();
  router.get("/jwks.json", (_req: Request, res: Response) => {
    res.setHeader("Cache-Control", "public, max-age=300");
    res.json(options.ring().jwks());
  });
  router.get("/oauth-authorization-server", (_req: Request, res: Response) => {
    const base = options.issuer;
    res.setHeader("Cache-Control", "public, max-age=300");
    res.json({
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
  return router;
}
