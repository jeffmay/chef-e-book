/**
 * The second sync server `LinkServer.spec.ts` links, beside the first on `localhost:3001`. It is on
 * another host, not only another port, because cookies ignore ports: two servers on one host take
 * each other's sessions.
 */
export const SECOND_SERVER = "http://127.0.0.1:3021";

/** The environment Playwright starts it with. */
export function secondServerEnv(): Record<string, string> {
  return {
    STORAGE_ENGINE: "local-memory",
    DATABASE_URL: "memory://",
    AI_ENGINE: "none",
    PORT: "3021",
    PUBLIC_URL: SECOND_SERVER,
    // The web app is on localhost, another site from 127.0.0.1
    COOKIE_SAME_SITE: "none",
  };
}
