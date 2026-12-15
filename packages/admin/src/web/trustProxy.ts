import { isIP } from "node:net";
import { Companion } from "@recipe-book/shared";
import { type } from "arktype";

/** The address ranges Express names (`trust proxy`). */
const RANGE_NAMES = new Set(["loopback", "linklocal", "uniquelocal"]);

/** One entry: a range name, an address, or a subnet written `<address>/<prefix length>`. */
function isProxyEntry(entry: string): boolean {
  const [address, prefix, ...rest] = entry.trim().split("/");
  if (address === undefined || rest.length > 0) return false;
  if (prefix === undefined) return RANGE_NAMES.has(address) || isIP(address) !== 0;
  const family = isIP(address);
  if (family === 0 || !/^\d{1,3}$/.test(prefix)) return false;
  return Number(prefix) <= (family === 4 ? 32 : 128);
}

/**
 * The proxies in front of the console whose `X-Forwarded-For` header names the visitor (Express's
 * `trust proxy`): comma-separated `loopback`, `linklocal`, `uniquelocal`, addresses and subnets
 * (`10.0.0.0/8`). Checked here, so a typo stops the server with a clear line instead of a stack.
 */
export const TrustProxy = Companion(
  "TrustProxy",
  type("string").narrow(
    (value, ctx) =>
      value.split(",").every(isProxyEntry) ||
      ctx.mustBe("loopback, linklocal, uniquelocal, addresses or subnets, comma-separated"),
  ),
);
export type TrustProxy = typeof TrustProxy.type.infer;
