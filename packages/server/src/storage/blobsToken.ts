/**
 * The token that lets code outside the site's own functions open its Netlify Blobs
 * (`NETLIFY_BLOBS_TOKEN`: a Netlify access token). Inside the site's runtime the platform supplies
 * access and this is unset. The admin console on its own Netlify site, and a laptop running
 * `npm run admin:setup` against the hosted data, need it. It is a secret, so it is read from the
 * environment where it is used and is not one of the server's settings.
 */
export function blobsTokenFrom(
  env: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const token = env["NETLIFY_BLOBS_TOKEN"];
  return token === undefined || token === "" ? undefined : token;
}
