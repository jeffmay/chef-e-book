/**
 * `/sync` and `/books` as a Netlify Edge Function (docs/serverless-plan.md PR 6), deployed as a
 * bundle (`../build.ts`). With `CHEFE_SYNC=function` the same app is deployed as a Node function
 * from `../fallback-functions/sync.ts` instead, if the edge's CPU limit proves too tight.
 */
import { buildSyncApp } from "../../edge/buildSyncApp.ts";
import { handleEdge } from "../../edge/passthrough.ts";

/** The edge runtime's global; only the part this file reads. */
declare const Netlify: { env: { get(name: string): string | undefined } };

let built: ReturnType<typeof buildSyncApp> | undefined;

export default async function handler(
  request: Request,
  context: { next(): Promise<Response> },
): Promise<Response> {
  // Built on the first request, so a missing setting is an answer, not a failed deploy
  built ??= buildSyncApp(Netlify.env);
  return handleEdge(built.app, request, context);
}

export const config = {
  path: ["/sync", "/books", "/books/*"],
  // `GET /books/:id/access` needs the admin database; the Node function answers it
  excludedPath: ["/books/*/access"],
};
