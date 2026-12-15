import { type LookupAddress, lookup as systemLookup } from "node:dns";
import { isIP, type LookupFunction } from "node:net";

import { Agent, buildConnector } from "undici";

import type { ApiEnv } from "#src/env";

// The addresses the platform connects to, to call the admin API of an environment: checked when
// the connection is made, on the address connected to, so that a name that resolves elsewhere
// later (DNS rebinding) changes nothing.

type AddressPolicy = ApiEnv["ENVIRONMENT_ADDRESSES"];

/** How the platform resolves the name of an environment: the system's; the tests give theirs. */
export const LOOKUP = Symbol("LOOKUP");

/** A connection the platform does not make: the address it would have reached, and why not. */
export class RefusedAddress extends Error {
  constructor(
    readonly address: string,
    readonly reason: string,
  ) {
    super(`The platform does not connect to ${address}: ${reason}`);
    this.name = "RefusedAddress";
  }
}

/**
 * Why an address is refused: `always`, whatever the setting, as no admin API is there and some
 * lead back to the server itself or to the metadata of its cloud; `public`, under
 * ENVIRONMENT_ADDRESSES=public only, as the internet does not route to it.
 */
interface Refusal {
  scope: "always" | "public";
  label: string;
}

interface Range extends Refusal {
  /** The first address of the range, as a number. */
  start: bigint;
  /** The length of its prefix. */
  prefix: number;
}

/** An IPv4 address as a number, or undefined for what is not one (four decimal bytes). */
function ipv4(text: string) {
  const parts = text.split(".");
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part) || Number(part) > 255)) {
    return undefined;
  }
  return parts.reduce((value, part) => (value << 8n) | BigInt(part), 0n);
}

/** An IPv6 address as a number, or undefined for what is not one; IPv4 may end it. */
function ipv6(text: string) {
  let head = text;
  let tail: bigint[] = [];
  const dotted = /:(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (dotted) {
    const embedded = ipv4(dotted[1]!);
    if (embedded === undefined) {
      return undefined;
    }
    // It stands for the last two groups. What is before it keeps its `::`, not a single colon.
    head = text.slice(0, dotted.index + 1);
    head = head.endsWith("::") ? head : head.slice(0, -1);
    tail = [embedded >> 16n, embedded & 0xffffn];
  }
  const halves = head.split("::");
  if (halves.length > 2) {
    return undefined;
  }
  const groupsOf = (half: string) => (half === "" ? [] : half.split(":"));
  const left = groupsOf(halves[0]!);
  const right = halves.length === 2 ? groupsOf(halves[1]!) : [];
  const groups = [...left, ...right];
  if (groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) {
    return undefined;
  }
  const missing = 8 - groups.length - tail.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) {
    return undefined;
  }
  const values = [
    ...left.map((group) => BigInt(`0x${group}`)),
    ...Array.from({ length: halves.length === 2 ? missing : 0 }, () => 0n),
    ...right.map((group) => BigInt(`0x${group}`)),
    ...tail,
  ];
  return values.reduce((value, group) => (value << 16n) | group, 0n);
}

function ranges(bits: 32 | 128, scope: Refusal["scope"], list: [string, string][]): Range[] {
  return list.map(([cidr, label]) => {
    const [address, prefix] = cidr.split("/") as [string, string];
    const start = bits === 32 ? ipv4(address) : ipv6(address);
    return { scope, label, start: start!, prefix: Number(prefix) };
  });
}

function within(value: bigint, bits: number, { start, prefix }: { start: bigint; prefix: number }) {
  const shift = BigInt(bits - prefix);
  return value >> shift === start >> shift;
}

const IPV4: Range[] = [
  ...ranges(32, "always", [
    ["0.0.0.0/8", "this network (0.0.0.0/8), which leads to this server"],
    [
      "169.254.0.0/16",
      "link-local (169.254.0.0/16), where clouds serve the metadata of their servers",
    ],
    ["224.0.0.0/4", "multicast (224.0.0.0/4)"],
    ["240.0.0.0/4", "reserved (240.0.0.0/4), broadcast included"],
    // Where clouds serve their metadata and the agents of their servers, outside link-local.
    ["100.100.100.200/32", "the metadata service of Alibaba Cloud (100.100.100.200)"],
    ["192.0.0.192/32", "the metadata service of Oracle Cloud Classic (192.0.0.192)"],
    ["168.63.129.16/32", "the host endpoint of Azure (168.63.129.16, WireServer)"],
  ]),
  ...ranges(32, "public", [
    ["127.0.0.0/8", "loopback (127.0.0.0/8), this server"],
    ["10.0.0.0/8", "private network (10.0.0.0/8)"],
    ["172.16.0.0/12", "private network (172.16.0.0/12)"],
    ["192.168.0.0/16", "private network (192.168.0.0/16)"],
    ["100.64.0.0/10", "shared address space (100.64.0.0/10), behind a carrier-grade NAT"],
    ["192.0.0.0/24", "IETF protocol assignments (192.0.0.0/24)"],
    ["192.0.2.0/24", "documentation (192.0.2.0/24)"],
    ["198.51.100.0/24", "documentation (198.51.100.0/24)"],
    ["203.0.113.0/24", "documentation (203.0.113.0/24)"],
    ["198.18.0.0/15", "benchmarking (198.18.0.0/15)"],
  ]),
];

const IPV6: Range[] = [
  ...ranges(128, "always", [
    ["::/128", "unspecified (::), which leads to this server"],
    ["fd00:ec2::254/128", "the metadata service of AWS (fd00:ec2::254)"],
    ["fd00:ec2::23/128", "the Pod Identity agent of AWS (fd00:ec2::23)"],
    ["fd20:ce::254/128", "the metadata service of Google Cloud (fd20:ce::254)"],
    ["fd00:c1::a9fe:a9fe/128", "the metadata service of Oracle Cloud (fd00:c1::a9fe:a9fe)"],
    ["fe80::/10", "link-local (fe80::/10)"],
    ["ff00::/8", "multicast (ff00::/8)"],
  ]),
  ...ranges(128, "public", [
    ["::1/128", "loopback (::1), this server"],
    ["fc00::/7", "unique local (fc00::/7), a private network"],
    ["fec0::/10", "site-local (fec0::/10), a private network"],
    ["2001:db8::/32", "documentation (2001:db8::/32)"],
    ["3fff::/20", "documentation (3fff::/20)"],
    ["2001:2::/48", "benchmarking (2001:2::/48)"],
    ["2001::/32", "Teredo (2001::/32)"],
    ["100::/64", "discard-only (100::/64)"],
  ]),
];

/** The internet of IPv6: what is outside is refused under `public`. */
const [GLOBAL_UNICAST] = ranges(128, "public", [["2000::/3", "not global unicast (2000::/3)"]]);

/**
 * An IPv6 form that carries an IPv4 address, `shift` bits from its end: it leads to that address,
 * and is read as it. With a `label`, the form itself is not routed on the internet either.
 */
function embedding(form: string, cidr: string, shift: bigint, label?: string) {
  const [range] = ranges(128, "public", [[cidr, label ?? form]]);
  return { form, range: range!, shift, routed: label === undefined };
}

const EMBEDDINGS = [
  embedding("IPv4-mapped", "::ffff:0:0/96", 0n),
  embedding("IPv4-translated", "::ffff:0:0:0/96", 0n, "IPv4-translated (::ffff:0:0:0/96)"),
  embedding("IPv4-compatible", "::/96", 0n, "IPv4-compatible (::/96), deprecated"),
  embedding("NAT64", "64:ff9b::/96", 0n),
  embedding("local-use NAT64", "64:ff9b:1::/48", 0n, "local-use NAT64 (64:ff9b:1::/48)"),
  embedding("6to4", "2002::/16", 80n),
];

function textOfIPv4(value: bigint) {
  return [24n, 16n, 8n, 0n].map((shift) => (value >> shift) & 0xffn).join(".");
}

function refusalOfIPv4(value: bigint): Refusal | undefined {
  return IPV4.find((range) => within(value, 32, range));
}

function refusalOfIPv6(value: bigint): Refusal | undefined {
  // `::` and `::1` are themselves, not IPv4-compatible forms of 0.0.0.0 and 0.0.0.1.
  const own = IPV6.find((range) => range.prefix === 128 && range.start === value);
  if (own) {
    return own;
  }
  for (const { form, range, shift, routed } of EMBEDDINGS) {
    if (within(value, 128, range)) {
      const embedded = (value >> shift) & 0xffffffffn;
      const refusal = refusalOfIPv4(embedded);
      if (refusal) {
        const label = `the ${form} form of ${textOfIPv4(embedded)}, ${refusal.label}`;
        return { scope: refusal.scope, label };
      }
      return routed ? undefined : range;
    }
  }
  const refusal = IPV6.find((range) => within(value, 128, range));
  if (refusal) {
    return refusal;
  }
  return within(value, 128, GLOBAL_UNICAST!) ? undefined : GLOBAL_UNICAST;
}

/** Why the platform does not connect to `address`, whatever the setting may be. */
function classify(address: string): Refusal | undefined {
  // As a host may write it: in brackets, with a final dot, a zone, in capitals.
  const host = address
    .replace(/^\[(.*)\]$/, "$1")
    .replace(/\.$/, "")
    .replace(/%.*$/, "")
    .toLowerCase();
  const value = isIP(host) === 4 ? ipv4(host) : isIP(host) === 6 ? ipv6(host) : undefined;
  if (value === undefined) {
    return { scope: "always", label: "not an IP address" };
  }
  return isIP(host) === 4 ? refusalOfIPv4(value) : refusalOfIPv6(value);
}

/** Why the platform does not connect to `address` under `policy`; undefined when it does. */
export function refusalOf(address: string, policy: AddressPolicy): string | undefined {
  const refusal = classify(address);
  if (refusal === undefined || (refusal.scope === "public" && policy === "any")) {
    return undefined;
  }
  return refusal.scope === "public"
    ? `${refusal.label}, refused as ENVIRONMENT_ADDRESSES is public`
    : refusal.label;
}

/**
 * `lookup`, checked: every address of the name, asked of `lookup` whatever Node asks, must be
 * allowed, as Node may try each (happy eyeballs); a name with one refused address is refused.
 * Node connects to what this answers, with no other resolution in between.
 */
export function guardedLookup(policy: AddressPolicy, lookup: LookupFunction): LookupFunction {
  return (hostname, options, callback) => {
    lookup(hostname, { ...options, all: true }, (error, found) => {
      if (error) {
        callback(error, "");
        return;
      }
      const addresses: LookupAddress[] =
        typeof found === "string" ? [{ address: found, family: isIP(found) }] : found;
      const [first] = addresses;
      if (first === undefined) {
        const missing = Object.assign(new Error(`No address for ${hostname}`), {
          code: "ENOTFOUND",
        });
        callback(missing, "");
        return;
      }
      for (const { address } of addresses) {
        const reason = refusalOf(address, policy);
        if (reason !== undefined) {
          callback(new RefusedAddress(address, reason), "");
          return;
        }
      }
      if (options.all) {
        callback(null, addresses);
      } else {
        callback(null, first.address, first.family);
      }
    });
  };
}

/**
 * The connections open at once to one origin of an environment, as a browser keeps to a host:
 * many pages reading it at once wait for one, within the 5 s of their call, instead of opening as
 * many connections (undici has no bound by default).
 */
export const ENVIRONMENT_CONNECTIONS = 6;

/**
 * The dispatcher of the calls to environments: one pool of connections kept alive per origin,
 * which connects only where `policy` lets it. Node connects to an IP address as it is written,
 * without a lookup: the connector checks it; a name goes through `guardedLookup`.
 */
export function environmentAgent(policy: AddressPolicy, lookup: LookupFunction = systemLookup) {
  const connect = buildConnector({ lookup: guardedLookup(policy, lookup) });
  const connector: buildConnector.connector = (options, callback) => {
    const reason = isIP(options.hostname) === 0 ? undefined : refusalOf(options.hostname, policy);
    if (reason === undefined) {
      connect(options, callback);
      return;
    }
    // As a failed connection does: later, not within the call.
    const refused = new RefusedAddress(options.hostname, reason);
    queueMicrotask(() => callback(refused, null));
  };
  return new Agent({ connect: connector, connections: ENVIRONMENT_CONNECTIONS });
}
