import { BlockList, isIP } from "node:net";
import { type } from "arktype";

/** The address ranges `ADMIN_TRUST_PROXY` may name besides single addresses and subnets. */
const NAMED_RANGES: Readonly<
  Record<string, readonly (readonly [string, number, "ipv4" | "ipv6"])[]>
> = {
  loopback: [
    ["127.0.0.0", 8, "ipv4"],
    ["::1", 128, "ipv6"],
  ],
  linklocal: [
    ["169.254.0.0", 16, "ipv4"],
    ["fe80::", 10, "ipv6"],
  ],
  uniquelocal: [
    ["10.0.0.0", 8, "ipv4"],
    ["172.16.0.0", 12, "ipv4"],
    ["192.168.0.0", 16, "ipv4"],
    ["fc00::", 7, "ipv6"],
  ],
};

/** `::ffff:203.0.113.7` (how Node reports an IPv4 peer on a dual-stack socket) as `203.0.113.7`. */
function plainAddress(address: string): string {
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address);
  return mapped?.[1] ?? address;
}

/** Whether an address belongs to one of the proxies `spec` names (see `TrustProxy`). */
export function createTrust(spec: string): (address: string) => boolean {
  const list = new BlockList();
  for (const raw of spec.split(",")) {
    const entry = raw.trim();
    const named = NAMED_RANGES[entry];
    if (named !== undefined) {
      for (const [network, prefix, family] of named) list.addSubnet(network, prefix, family);
      continue;
    }
    const [address = "", prefix] = entry.split("/");
    const family = isIP(address) === 4 ? "ipv4" : "ipv6";
    if (prefix === undefined) list.addAddress(address, family);
    else list.addSubnet(address, Number(prefix), family);
  }
  return (address) => {
    const plain = plainAddress(address);
    const family = isIP(plain);
    return family !== 0 && list.check(plain, family === 4 ? "ipv4" : "ipv6");
  };
}

/**
 * Finds the visitor's address from the connection's address and `X-Forwarded-For`: starting at the
 * connection, each address that is a trusted proxy hands over to the one before it in the header,
 * and the first that is not trusted is the visitor (the same walk as Express's `trust proxy`, so a
 * client cannot name itself by sending its own header through a proxy that is not listed).
 */
export function visitorAddress(
  remote: string | undefined,
  forwardedFor: string | null,
  trusts: (address: string) => boolean,
): string | undefined {
  if (remote === undefined) return undefined;
  const chain = [
    remote,
    ...(forwardedFor ?? "")
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part !== "")
      .reverse(),
  ];
  let i = 0;
  while (i < chain.length - 1 && trusts(chain[i] ?? "")) i++;
  return plainAddress(chain[i] ?? remote);
}

const NodeBindings = type({ "incoming?": { "socket?": { "remoteAddress?": "string" } } });

/** The address of the connection under a Node server (`@hono/node-server`'s `env.incoming`). */
export function connectionAddress(env: unknown): string | undefined {
  const bindings = NodeBindings(env);
  return bindings instanceof type.errors ? undefined : bindings.incoming?.socket?.remoteAddress;
}

/** Works out who is asking: from a request and the server's `env` (the Hono bindings). */
export type ClientAddress = (request: Request, env: unknown) => string | undefined;

/** The default: the Node connection and `X-Forwarded-For`, trusting the proxies `spec` names. */
export function clientAddressBehind(spec: string): ClientAddress {
  const trusts = createTrust(spec);
  return (request, env) =>
    visitorAddress(connectionAddress(env), request.headers.get("x-forwarded-for"), trusts);
}
