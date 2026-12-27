/**
 * The AI queue's upkeep, every minute (docs/serverless-plan.md PR 11): workers that have stopped
 * sending heartbeats are marked down, and requests no worker will run fail so the app is told.
 * Stealing a silent worker's requests does not wait for this (a claim looks at heartbeats and leases
 * itself). Inert until `netlify.toml` names this folder as `functions`.
 */
import { runQueueSweepFromEnv } from "../../api/apiEnv.ts";

export default async function handler(): Promise<Response> {
  const result = await runQueueSweepFromEnv(process.env);
  if (result.workers_down + result.exhausted + result.unserved > 0) {
    console.log("AI queue swept", JSON.stringify(result));
  }
  return Response.json(result);
}

export const config = { schedule: "* * * * *" };
