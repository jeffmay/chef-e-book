import { describe, expect, it } from "vitest";
import {
  clientAddressBehind,
  connectionAddress,
  createTrust,
  visitorAddress,
} from "../clientAddress.ts";

describe("createTrust", () => {
  const trusts = createTrust("loopback, 10.0.0.0/8, 198.51.100.9");

  it.each(["127.0.0.1", "::1", "::ffff:127.0.0.1", "10.4.5.6", "198.51.100.9"])(
    "trusts %s",
    (address) => {
      expect(trusts(address)).toBe(true);
    },
  );

  it.each(["203.0.113.7", "11.0.0.1", "198.51.100.10", "2001:db8::1", "not an address"])(
    "does not trust %s",
    (address) => {
      expect(trusts(address)).toBe(false);
    },
  );

  it("knows the named ranges", () => {
    const named = createTrust("linklocal, uniquelocal");
    expect(named("169.254.1.1")).toBe(true);
    expect(named("172.20.0.1")).toBe(true);
    expect(named("192.168.1.1")).toBe(true);
    expect(named("fd00::1")).toBe(true);
    expect(named("172.32.0.1")).toBe(false);
  });
});

describe("visitorAddress", () => {
  const trusts = createTrust("10.0.0.0/8");

  it("is the connection itself when it is not a trusted proxy, whatever the header says", () => {
    expect(visitorAddress("203.0.113.7", "1.2.3.4", trusts)).toBe("203.0.113.7");
  });

  it("is the first address from the right that is not a trusted proxy", () => {
    expect(visitorAddress("10.0.0.1", "203.0.113.7", trusts)).toBe("203.0.113.7");
    expect(visitorAddress("10.0.0.1", "9.9.9.9, 203.0.113.7, 10.0.0.2", trusts)).toBe(
      "203.0.113.7",
    );
  });

  it("cannot be named by a client behind a proxy that does not overwrite the header", () => {
    expect(visitorAddress("10.0.0.1", "6.6.6.6, 203.0.113.7", trusts)).toBe("203.0.113.7");
  });

  it("is the last address in the chain when every one is trusted", () => {
    expect(visitorAddress("10.0.0.1", "10.0.0.5", trusts)).toBe("10.0.0.5");
  });

  it("writes an IPv4 peer on a dual-stack socket as IPv4", () => {
    expect(visitorAddress("::ffff:203.0.113.7", null, trusts)).toBe("203.0.113.7");
  });

  it("is unknown with no connection to go by", () => {
    expect(visitorAddress(undefined, "203.0.113.7", trusts)).toBeUndefined();
  });
});

describe("connectionAddress", () => {
  it("reads the Node server's bindings and nothing else", () => {
    expect(connectionAddress({ incoming: { socket: { remoteAddress: "127.0.0.1" } } })).toBe(
      "127.0.0.1",
    );
    expect(connectionAddress(undefined)).toBeUndefined();
    expect(connectionAddress({ incoming: {} })).toBeUndefined();
    expect(connectionAddress({ incoming: { socket: { remoteAddress: 5 } } })).toBeUndefined();
  });
});

describe("clientAddressBehind", () => {
  it("combines the connection and X-Forwarded-For", () => {
    const address = clientAddressBehind("loopback");
    const env = { incoming: { socket: { remoteAddress: "::1" } } };
    const request = new Request("http://admin.test/", {
      headers: { "x-forwarded-for": "203.0.113.7" },
    });
    expect(address(request, env)).toBe("203.0.113.7");
    expect(address(new Request("http://admin.test/"), env)).toBe("::1");
    expect(address(request, {})).toBeUndefined();
  });
});
