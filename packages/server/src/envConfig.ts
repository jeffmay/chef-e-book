/**
 * The settings in this process's environment, read when a server or script starts. It is apart from
 * `config.ts` so that importing the schema reads nothing: a Netlify build of the web app alone must
 * not fail over a server setting it does not use.
 */
import { parseServerConfig } from "./config.ts";

export default parseServerConfig(process.env);
