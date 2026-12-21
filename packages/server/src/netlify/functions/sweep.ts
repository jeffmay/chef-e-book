/**
 * The hourly work the long-running server does on a timer (rotating and publishing the token keys,
 * finishing idle AI jobs, clearing old prompts and answers), as a Netlify scheduled function
 * (docs/serverless-plan.md PR 7). Inert until `netlify.toml` names this folder as `functions`.
 */
import { runSweepFromEnv } from "../../api/apiEnv.ts";

export default async function handler(): Promise<Response> {
  const result = await runSweepFromEnv(process.env);
  console.log("Sweep done", JSON.stringify(result));
  return Response.json(result);
}

export const config = { schedule: "@hourly" };
