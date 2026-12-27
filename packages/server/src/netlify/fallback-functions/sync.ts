/**
 * The same app as `../edge-functions/sync.ts`, as a Node function: the fallback if `/sync` does not
 * fit the edge's 50 ms of CPU (docs/serverless-plan.md PR 4). Use one or the other, never both
 * (`netlify.toml` names this folder as `functions` only when the edge function is not used; it holds nothing else, so the API function never shares a deploy with it).
 */
import { buildSyncApp } from "../../edge/buildSyncApp.ts";
import { isPassthrough } from "../../edge/passthrough.ts";

let built: ReturnType<typeof buildSyncApp> | undefined;

export default async function handler(request: Request): Promise<Response> {
  built ??= buildSyncApp({ get: (name) => process.env[name] });
  const response = await built.app.fetch(request);
  // There is no next handler to pass to here: `config.excludedPath` keeps those requests away
  return isPassthrough(response) ? new Response(null, { status: 404 }) : response;
}

export const config = {
  path: ["/sync", "/books", "/books/*"],
  excludedPath: ["/books/*/access"],
};
