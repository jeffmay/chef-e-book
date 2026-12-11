import { Router, type Request, type Response } from "express";
import type { SigningKeyRing } from "../auth/signingKeys.ts";

/**
 * `/.well-known/jwks.json`: the public keys this server's access tokens are signed with (ML-DSA-65,
 * `kty: "AKP"`), so anyone holding a token can check it.
 */
export function createWellKnownRouter(ring: () => SigningKeyRing): Router {
  const router = Router();
  router.get("/jwks.json", (_req: Request, res: Response) => {
    res.setHeader("Cache-Control", "public, max-age=300");
    res.json(ring().jwks());
  });
  return router;
}
