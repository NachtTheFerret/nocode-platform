import { once } from "node:events";
import { createServer } from "node:http";
import net, { type AddressInfo, type LookupFunction } from "node:net";

import { fetch } from "undici";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  ENVIRONMENT_CONNECTIONS,
  environmentAgent,
  guardedLookup,
  RefusedAddress,
  refusalOf,
} from "#src/projects/addresses";

/** Connects under both settings. */
const OPEN = [null, null] as const;
/** Refused under both settings, for `reason`. */
const always = (reason: RegExp) => [reason, reason] as const;
/** Refused under `public` only, for `reason`. */
const publicOnly = (reason: RegExp) => [null, reason] as const;

describe("the addresses the platform connects to", () => {
  it.each([
    // IPv4, refused whatever the setting: each range, its first and last address, and around it.
    ["0.0.0.0", ...always(/this network \(0\.0\.0\.0\/8\)/)],
    ["0.255.255.255", ...always(/this network/)],
    ["1.0.0.0", ...OPEN],
    ["169.253.255.255", ...OPEN],
    ["169.254.0.0", ...always(/link-local \(169\.254\.0\.0\/16\)/)],
    ["169.254.169.254", ...always(/link-local .*metadata/)],
    ["169.254.255.255", ...always(/link-local/)],
    ["169.255.0.0", ...OPEN],
    ["223.255.255.255", ...OPEN],
    ["224.0.0.0", ...always(/multicast \(224\.0\.0\.0\/4\)/)],
    ["239.255.255.255", ...always(/multicast/)],
    ["240.0.0.0", ...always(/reserved \(240\.0\.0\.0\/4\)/)],
    ["255.255.255.255", ...always(/reserved .*broadcast/)],
    // IPv4, refused under `public`: what the internet does not route.
    ["126.255.255.255", ...OPEN],
    ["127.0.0.0", ...publicOnly(/loopback \(127\.0\.0\.0\/8\)/)],
    ["127.0.0.1", ...publicOnly(/loopback/)],
    ["127.255.255.255", ...publicOnly(/loopback/)],
    ["128.0.0.0", ...OPEN],
    ["9.255.255.255", ...OPEN],
    ["10.0.0.0", ...publicOnly(/private network \(10\.0\.0\.0\/8\)/)],
    ["10.255.255.255", ...publicOnly(/private network/)],
    ["11.0.0.0", ...OPEN],
    ["172.15.255.255", ...OPEN],
    ["172.16.0.0", ...publicOnly(/private network \(172\.16\.0\.0\/12\)/)],
    ["172.31.255.255", ...publicOnly(/private network/)],
    ["172.32.0.0", ...OPEN],
    ["192.167.255.255", ...OPEN],
    ["192.168.0.0", ...publicOnly(/private network \(192\.168\.0\.0\/16\)/)],
    ["192.168.255.255", ...publicOnly(/private network/)],
    ["192.169.0.0", ...OPEN],
    ["100.63.255.255", ...OPEN],
    ["100.64.0.0", ...publicOnly(/shared address space \(100\.64\.0\.0\/10\)/)],
    ["100.127.255.255", ...publicOnly(/shared address space/)],
    ["100.128.0.0", ...OPEN],
    ["192.0.0.0", ...publicOnly(/IETF protocol assignments \(192\.0\.0\.0\/24\)/)],
    ["192.0.0.255", ...publicOnly(/IETF protocol assignments/)],
    ["192.0.1.0", ...OPEN],
    ["192.0.2.1", ...publicOnly(/documentation \(192\.0\.2\.0\/24\)/)],
    ["198.51.100.1", ...publicOnly(/documentation \(198\.51\.100\.0\/24\)/)],
    ["203.0.113.255", ...publicOnly(/documentation \(203\.0\.113\.0\/24\)/)],
    ["198.17.255.255", ...OPEN],
    ["198.18.0.0", ...publicOnly(/benchmarking \(198\.18\.0\.0\/15\)/)],
    ["198.19.255.255", ...publicOnly(/benchmarking/)],
    ["198.20.0.0", ...OPEN],
    ["8.8.8.8", ...OPEN],
    // The metadata and the host endpoints of clouds outside link-local: never an admin API.
    ["100.100.100.200", ...always(/metadata service of Alibaba Cloud \(100\.100\.100\.200\)/)],
    ["100.100.100.199", ...publicOnly(/shared address space/)],
    ["192.0.0.192", ...always(/metadata service of Oracle Cloud Classic \(192\.0\.0\.192\)/)],
    ["192.0.0.191", ...publicOnly(/IETF protocol assignments/)],
    ["168.63.129.16", ...always(/host endpoint of Azure \(168\.63\.129\.16, WireServer\)/)],
    ["168.63.129.15", ...OPEN],
    ["::ffff:168.63.129.16", ...always(/IPv4-mapped form of 168\.63\.129\.16, the host endpoint/)],
    // IPv6, refused whatever the setting.
    ["::", ...always(/unspecified \(::\)/)],
    ["fe80::", ...always(/link-local \(fe80::\/10\)/)],
    ["febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff", ...always(/link-local/)],
    ["FE80::1", ...always(/link-local/)],
    ["ff00::", ...always(/multicast \(ff00::\/8\)/)],
    ["FF02::1", ...always(/multicast/)],
    ["fd00:ec2::254", ...always(/metadata service of AWS \(fd00:ec2::254\)/)],
    ["FD00:EC2:0:0:0:0:0:254", ...always(/metadata service of AWS/)],
    ["fd00:ec2::253", ...publicOnly(/unique local \(fc00::\/7\)/)],
    ["fd00:ec2::23", ...always(/Pod Identity agent of AWS \(fd00:ec2::23\)/)],
    ["fd20:ce::254", ...always(/metadata service of Google Cloud \(fd20:ce::254\)/)],
    ["fd00:c1::a9fe:a9fe", ...always(/metadata service of Oracle Cloud \(fd00:c1::a9fe:a9fe\)/)],
    // IPv6, refused under `public`.
    ["::1", ...publicOnly(/loopback \(::1\)/)],
    ["fc00::", ...publicOnly(/unique local/)],
    ["fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff", ...publicOnly(/unique local/)],
    ["fec0::1", ...publicOnly(/site-local \(fec0::\/10\)/)],
    ["2001:db8::1", ...publicOnly(/documentation \(2001:db8::\/32\)/)],
    ["3fff::1", ...publicOnly(/documentation \(3fff::\/20\)/)],
    ["2001:2::1", ...publicOnly(/benchmarking \(2001:2::\/48\)/)],
    ["2001::1", ...publicOnly(/Teredo \(2001::\/32\)/)],
    ["100::1", ...publicOnly(/discard-only \(100::\/64\)/)],
    ["1fff:ffff:ffff:ffff:ffff:ffff:ffff:ffff", ...publicOnly(/not global unicast \(2000::\/3\)/)],
    ["4000::", ...publicOnly(/not global unicast/)],
    ["2000::", ...OPEN],
    ["2606:4700:4700::1111", ...OPEN],
    ["2A00:1450:4007:80E::200E", ...OPEN],
    // The IPv6 forms that carry an IPv4 address are read as that address.
    ["::ffff:169.254.169.254", ...always(/IPv4-mapped form of 169\.254\.169\.254, link-local/)],
    ["::ffff:a9fe:a9fe", ...always(/IPv4-mapped form of 169\.254\.169\.254/)],
    ["::FFFF:A9FE:A9FE", ...always(/IPv4-mapped form of 169\.254\.169\.254/)],
    ["::ffff:0.0.0.0", ...always(/IPv4-mapped form of 0\.0\.0\.0, this network/)],
    ["::ffff:224.0.0.1", ...always(/IPv4-mapped form of 224\.0\.0\.1, multicast/)],
    ["::ffff:127.0.0.1", ...publicOnly(/IPv4-mapped form of 127\.0\.0\.1, loopback/)],
    ["::ffff:7f00:1", ...publicOnly(/IPv4-mapped form of 127\.0\.0\.1/)],
    ["::ffff:192.168.1.1", ...publicOnly(/IPv4-mapped form of 192\.168\.1\.1, private network/)],
    ["::ffff:8.8.8.8", ...OPEN],
    ["::169.254.169.254", ...always(/IPv4-compatible form of 169\.254\.169\.254, link-local/)],
    ["::a9fe:a9fe", ...always(/IPv4-compatible form of 169\.254\.169\.254/)],
    ["::2", ...always(/IPv4-compatible form of 0\.0\.0\.2, this network/)],
    ["::8.8.8.8", ...publicOnly(/IPv4-compatible \(::\/96\), deprecated/)],
    ["::ffff:0:a9fe:a9fe", ...always(/IPv4-translated form of 169\.254\.169\.254/)],
    ["64:ff9b::169.254.169.254", ...always(/NAT64 form of 169\.254\.169\.254, link-local/)],
    ["64:ff9b::a9fe:a9fe", ...always(/NAT64 form of 169\.254\.169\.254/)],
    ["64:ff9b::a00:1", ...publicOnly(/NAT64 form of 10\.0\.0\.1, private network/)],
    ["64:ff9b::808:808", ...OPEN],
    ["64:ff9b:1::a9fe:a9fe", ...always(/NAT64 form of 169\.254\.169\.254/)],
    ["64:ff9b:1::808:808", ...publicOnly(/local-use NAT64 \(64:ff9b:1::\/48\)/)],
    ["2002:a9fe:a9fe::1", ...always(/6to4 form of 169\.254\.169\.254/)],
    ["2002:808:808::1", ...OPEN],
    // As a host may write them: a final dot, brackets, a zone.
    ["169.254.169.254.", ...always(/link-local/)],
    ["127.0.0.1.", ...publicOnly(/loopback/)],
    ["[fe80::1]", ...always(/link-local/)],
    ["[::FFFF:169.254.169.254]", ...always(/IPv4-mapped form of 169\.254\.169\.254/)],
    ["fe80::1%eth0", ...always(/link-local/)],
    // What is no IP address is never connected to.
    ["", ...always(/not an IP address/)],
    ["localhost", ...always(/not an IP address/)],
    ["127.1", ...always(/not an IP address/)],
    ["1.2.3.4.5", ...always(/not an IP address/)],
    ["::ffff:1.2.3", ...always(/not an IP address/)],
  ] as const)("%s: under any %s, under public %s", (address, underAny, underPublic) => {
    for (const [policy, expected] of [
      ["any", underAny],
      ["public", underPublic],
    ] as const) {
      const reason = refusalOf(address, policy);
      if (expected === null) {
        expect(reason, policy).toBeUndefined();
      } else {
        expect(reason, policy).toMatch(expected);
      }
    }
  });

  it("says when a refusal comes from ENVIRONMENT_ADDRESSES=public, and only then", () => {
    expect(refusalOf("10.0.0.1", "public")).toMatch(/refused as ENVIRONMENT_ADDRESSES is public$/);
    expect(refusalOf("::ffff:127.0.0.1", "public")).toMatch(/ENVIRONMENT_ADDRESSES is public$/);
    expect(refusalOf("169.254.169.254", "public")).not.toMatch(/ENVIRONMENT_ADDRESSES/);
  });
});

/** A resolution of names that gives `addresses` for each name, as many as there are. */
function resolvingTo(...addresses: string[]) {
  return vi.fn<LookupFunction>((_hostname, options, callback) => {
    const found = addresses.map((address) => ({ address, family: net.isIP(address) }));
    if (options.all) {
      callback(null, found);
    } else {
      callback(null, found[0]!.address, found[0]!.family);
    }
  });
}

/** What a guarded lookup answers for `hostname`, asked with `options`. */
function resolve(lookup: LookupFunction, options: { all?: boolean } = {}) {
  return new Promise<{ error: Error | null; address: unknown; family: unknown }>((done) => {
    lookup("api.example", options, (error, address, family) => done({ error, address, family }));
  });
}

describe("the names of environments, checked once resolved", () => {
  it.each([
    ["an allowed then a refused one", ["127.0.0.1", "169.254.169.254"]],
    ["a refused then an allowed one", ["169.254.169.254", "127.0.0.1"]],
    ["an IPv6 one refused among IPv4 ones", ["8.8.8.8", "fe80::1", "1.1.1.1"]],
  ])(
    "refuses a name with %s, as Node asks for all of them to try each (happy eyeballs)",
    async (_name, addresses) => {
      const lookup = resolvingTo(...addresses);

      const { error } = await resolve(guardedLookup("any", lookup), { all: true });

      expect(error).toBeInstanceOf(RefusedAddress);
      expect((error as RefusedAddress).address).toBe(
        addresses.find((one) => refusalOf(one, "any")),
      );
    },
  );

  it("gives every address when each is allowed, and the first when one is asked", async () => {
    const lookup = resolvingTo("::1", "127.0.0.1");

    const all = await resolve(guardedLookup("any", lookup), { all: true });
    const one = await resolve(guardedLookup("any", lookup));

    expect(all).toEqual({
      error: null,
      address: [
        { address: "::1", family: 6 },
        { address: "127.0.0.1", family: 4 },
      ],
      family: undefined,
    });
    expect(one).toEqual({ error: null, address: "::1", family: 6 });
    // Each address is checked, the one Node would try second too.
    expect(lookup).toHaveBeenLastCalledWith("api.example", { all: true }, expect.any(Function));
  });

  it("refuses under public a name of this machine, asked for one address", async () => {
    const { error } = await resolve(guardedLookup("public", resolvingTo("8.8.8.8", "::1")));

    expect(error).toBeInstanceOf(RefusedAddress);
    expect(error?.message).toMatch(/does not connect to ::1: loopback/);
  });

  it("passes on a name that does not resolve, and refuses an answer that holds no address", async () => {
    const missing = Object.assign(new Error("getaddrinfo ENOTFOUND api.example"), {
      code: "ENOTFOUND",
    });
    const failing: LookupFunction = (_hostname, _options, callback) => callback(missing, "");

    expect((await resolve(guardedLookup("any", failing), { all: true })).error).toBe(missing);
    expect((await resolve(guardedLookup("any", resolvingTo()), { all: true })).error).toMatchObject(
      { code: "ENOTFOUND" },
    );
    expect(
      (await resolve(guardedLookup("any", resolvingTo("not-an-address")), { all: true })).error,
    ).toBeInstanceOf(RefusedAddress);
  });
});

describe("the connections of the platform to one environment", () => {
  it(`opens ${ENVIRONMENT_CONNECTIONS} at most, the other calls waiting for one`, async () => {
    let open = 0;
    let most = 0;
    // Answers after a while: the calls asked together are under way together.
    const server = createServer((_request, response) => {
      setTimeout(() => response.end("ok"), 50);
    });
    server.on("connection", (socket) => {
      open += 1;
      most = Math.max(most, open);
      socket.on("close", () => {
        open -= 1;
      });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    const agent = environmentAgent("any");
    try {
      // Different pages, as many readers of the same environment at once.
      const answers = await Promise.all(
        Array.from({ length: 20 }, (_, n) =>
          fetch(`http://127.0.0.1:${port}/page-${n}`, { dispatcher: agent }).then((response) =>
            response.text(),
          ),
        ),
      );
      expect(answers).toEqual(Array.from({ length: 20 }, () => "ok"));
      expect(most).toBe(ENVIRONMENT_CONNECTIONS);
    } finally {
      await agent.close();
      server.closeAllConnections();
      server.close();
    }
  });
});

describe("the connections of the platform to environments", () => {
  let connections = 0;
  const server = createServer((_request, response) => response.end("ok"));
  server.on("connection", () => {
    connections += 1;
  });
  let port: number;
  const agents: ReturnType<typeof environmentAgent>[] = [];
  /** An agent under `policy`, closed after the tests. */
  const agentOf = (...options: Parameters<typeof environmentAgent>) => {
    const agent = environmentAgent(...options);
    agents.push(agent);
    return agent;
  };

  beforeAll(async () => {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    port = (server.address() as AddressInfo).port;
  });

  afterEach(() => {
    connections = 0;
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await Promise.all(agents.map((agent) => agent.close()));
    server.closeAllConnections();
    server.close();
  });

  /** Why fetch failed, the error under its TypeError. */
  async function failureOf(url: string, dispatcher: ReturnType<typeof environmentAgent>) {
    const error = await fetch(url, { dispatcher }).then(
      () => undefined,
      (failure: unknown) => failure,
    );
    return (error as { cause?: unknown } | undefined)?.cause;
  }

  it("connects to this machine under any, and opens no socket to it under public", async () => {
    const response = await fetch(`http://127.0.0.1:${port}/`, { dispatcher: agentOf("any") });
    expect(await response.text()).toBe("ok");
    expect(connections).toBe(1);
    connections = 0;
    const connect = vi.spyOn(net, "connect");

    const cause = await failureOf(`http://127.0.0.1:${port}/`, agentOf("public"));

    expect(cause).toBeInstanceOf(RefusedAddress);
    expect(connect).not.toHaveBeenCalled();
    expect(connections).toBe(0);
  });

  it("checks an IP address in the URL, which Node connects to without a lookup", async () => {
    const lookup = resolvingTo("8.8.8.8");
    const connect = vi.spyOn(net, "connect");

    const mapped = await failureOf("http://[::ffff:169.254.169.254]/", agentOf("any", lookup));
    const literal = await failureOf("http://169.254.169.254/", agentOf("any", lookup));

    expect(mapped).toBeInstanceOf(RefusedAddress);
    expect((mapped as RefusedAddress).address).toBe("::ffff:a9fe:a9fe");
    expect((mapped as RefusedAddress).reason).toMatch(/IPv4-mapped form of 169\.254\.169\.254/);
    expect(literal).toBeInstanceOf(RefusedAddress);
    expect(lookup).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });

  it("checks the addresses of a name reached over https, as over http, and connects to none", async () => {
    const lookup = resolvingTo("127.0.0.1");

    // The server here counts what reaches it, a TLS handshake it cannot answer included: a spy on
    // net.connect would see nothing, as undici opens an https socket with tls.connect, and a spy
    // on tls.connect would see the socket whose lookup refuses the name, which connects nowhere.
    const cause = await failureOf(`https://api.example:${port}/`, agentOf("public", lookup));

    expect(cause).toBeInstanceOf(RefusedAddress);
    expect((cause as RefusedAddress).address).toBe("127.0.0.1");
    expect(lookup).toHaveBeenCalledWith("api.example", expect.anything(), expect.any(Function));
    expect(connections).toBe(0);
  });

  it("connects to a name at the address it checked, and to none when one of its addresses is refused", async () => {
    const here = await fetch(`http://api.example:${port}/`, {
      dispatcher: agentOf("any", resolvingTo("127.0.0.1")),
    });
    expect(await here.text()).toBe("ok");
    expect(connections).toBe(1);
    connections = 0;

    const cause = await failureOf(
      `http://api.example:${port}/`,
      agentOf("any", resolvingTo("127.0.0.1", "169.254.169.254")),
    );

    expect(cause).toBeInstanceOf(RefusedAddress);
    expect(connections).toBe(0);
  });
});
