import net from 'node:net';

/**
 * Normalizes and validates an IPv4 or IPv6 address string using `node:net`.
 * - Strips IPv4-mapped IPv6 prefix (`::ffff:127.0.0.1` -> `127.0.0.1`).
 * - Canonicalizes IPv6 representation via WHATWG URL host serialization.
 * - Rejects hostnames, wildcards, whitespace-injected values, and malformed strings.
 */
export function normalizeIpAddress(rawIp) {
  if (typeof rawIp !== 'string') {
    return null;
  }
  const trimmed = rawIp.trim();
  if (trimmed.length === 0) {
    return null;
  }

  let candidate = trimmed;
  if (candidate.toLowerCase().startsWith('::ffff:')) {
    const mappedV4 = candidate.slice(7);
    if (net.isIP(mappedV4) === 4) {
      return mappedV4;
    }
  }

  const family = net.isIP(candidate);
  if (family === 4) {
    return candidate;
  }
  if (family === 6) {
    try {
      const host = new URL(`http://[${candidate}]/`).hostname;
      return host.slice(1, -1).toLowerCase();
    } catch {
      return candidate.toLowerCase();
    }
  }
  return null;
}

/**
 * Parses and validates a single exact IP or CIDR entry using `node:net`.
 * Rejects hostnames, wildcards, empty strings, invalid prefix lengths, and malformed entries.
 */
export function parseTrustedProxyEntry(rawEntry) {
  if (typeof rawEntry !== 'string') {
    throw new TypeError('Trusted proxy entry must be a string');
  }
  const trimmed = rawEntry.trim();
  if (trimmed.length === 0) {
    throw new TypeError('Trusted proxy entry must not be empty');
  }

  const slashIdx = trimmed.indexOf('/');
  if (slashIdx === -1) {
    const normalized = normalizeIpAddress(trimmed);
    if (!normalized) {
      throw new TypeError(`Invalid trusted proxy IP address: ${trimmed}`);
    }
    const type = net.isIP(normalized) === 4 ? 'ipv4' : 'ipv6';
    return { kind: 'address', type, address: normalized, raw: normalized };
  }

  if (trimmed.indexOf('/', slashIdx + 1) !== -1) {
    throw new TypeError(`Invalid trusted proxy CIDR entry: ${trimmed}`);
  }

  const rawIp = trimmed.slice(0, slashIdx).trim();
  const rawPrefix = trimmed.slice(slashIdx + 1).trim();
  if (!/^\d+$/.test(rawPrefix)) {
    throw new TypeError(`Invalid CIDR prefix length in: ${trimmed}`);
  }

  const normalizedIp = normalizeIpAddress(rawIp);
  if (!normalizedIp) {
    throw new TypeError(`Invalid IP address in CIDR entry: ${trimmed}`);
  }

  const family = net.isIP(normalizedIp);
  const maxPrefix = family === 4 ? 32 : 128;
  const prefix = Number(rawPrefix);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > maxPrefix) {
    throw new TypeError(`CIDR prefix must be between 0 and ${maxPrefix} in: ${trimmed}`);
  }

  return {
    kind: 'subnet',
    type: family === 4 ? 'ipv4' : 'ipv6',
    network: normalizedIp,
    prefix,
    raw: `${normalizedIp}/${prefix}`,
  };
}

/**
 * Parses a comma-separated string or string array of explicit trusted proxy IPs/CIDRs.
 * Throws a TypeError on any invalid entry.
 */
export function parseTrustedProxyIps(rawValue) {
  if (rawValue === undefined || rawValue === null) {
    return Object.freeze([]);
  }

  const parts = Array.isArray(rawValue)
    ? rawValue
    : typeof rawValue === 'string'
      ? rawValue.split(',')
      : null;

  if (!parts) {
    throw new TypeError('TRUSTED_PROXY_IPS must be a comma-separated string or array');
  }

  const parsed = [];
  for (const part of parts) {
    if (typeof part !== 'string') {
      throw new TypeError('Trusted proxy entry must be a string');
    }
    const trimmed = part.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const entry = parseTrustedProxyEntry(trimmed);
    parsed.push(entry.raw);
  }

  return Object.freeze(parsed);
}

/**
 * Builds a `net.BlockList`-backed matcher for explicit trusted proxy IPs/CIDRs.
 * Never treats arbitrary private, loopback, link-local, or ULA addresses as trusted
 * unless explicitly included in `entries`.
 */
export function createTrustedProxyMatcher(entries = []) {
  const blockList = new net.BlockList();
  let count = 0;

  for (const rawEntry of entries) {
    const parsed = parseTrustedProxyEntry(rawEntry);
    if (parsed.kind === 'address') {
      blockList.addAddress(parsed.address, parsed.type);
    } else {
      blockList.addSubnet(parsed.network, parsed.prefix, parsed.type);
    }
    count += 1;
  }

  function isTrusted(rawIp) {
    if (count === 0) {
      return false;
    }
    const normalized = normalizeIpAddress(rawIp);
    if (!normalized) {
      return false;
    }
    const type = net.isIP(normalized) === 4 ? 'ipv4' : 'ipv6';
    return blockList.check(normalized, type);
  }

  return {
    isTrusted,
    size: count,
  };
}

/**
 * Builds an Express `trust proxy` predicate aligned with the WebSocket trust boundary.
 * Returns `false` when hop count is 0/false or when `trustedProxyIps` is empty.
 */
export function createExpressTrustProxy({
  trustProxy = false,
  trustedProxyIps = [],
} = {}) {
  const hops = Number.isInteger(trustProxy) && trustProxy > 0 ? trustProxy : 0;
  const matcher = createTrustedProxyMatcher(trustedProxyIps);
  if (hops === 0 || matcher.size === 0) {
    return false;
  }

  return function isTrustedExpressHop(ip, hopIndex) {
    return hopIndex < hops && matcher.isTrusted(ip);
  };
}

/**
 * Safely resolves the real client IP for HTTP or WebSocket upgrades:
 * - Returns normalized socket `remoteAddress` when `trustProxy` is disabled,
 *   when `trustedProxyMatcher` is empty, or when the immediate peer is NOT allowlisted.
 * - Walks at most `trustProxy` hops right-to-left through `X-Forwarded-For`, refusing
 *   to clamp insufficient chains onto client-controlled entries and rejecting malformed hops.
 */
export function resolveClientIp({
  remoteAddress,
  forwardedFor,
  trustProxy = false,
  trustedProxyMatcher = null,
} = {}) {
  const peerIp = normalizeIpAddress(remoteAddress) || 'unknown';
  const hops = Number.isInteger(trustProxy) && trustProxy > 0 ? trustProxy : 0;

  if (
    hops === 0 ||
    !trustedProxyMatcher ||
    typeof trustedProxyMatcher.isTrusted !== 'function' ||
    !trustedProxyMatcher.isTrusted(peerIp)
  ) {
    return peerIp;
  }

  const rawHeader = Array.isArray(forwardedFor) ? forwardedFor.join(',') : forwardedFor;
  if (typeof rawHeader !== 'string' || rawHeader.trim().length === 0) {
    return peerIp;
  }

  const rawParts = rawHeader
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (rawParts.length < hops) {
    // Insufficient forwarded chain: never clamp onto a client-controlled header.
    return peerIp;
  }

  let current = peerIp;
  let idx = rawParts.length - 1;

  for (let step = 0; step < hops; step += 1) {
    if (!trustedProxyMatcher.isTrusted(current)) {
      return current;
    }
    const candidate = normalizeIpAddress(rawParts[idx]);
    if (!candidate) {
      return peerIp;
    }
    current = candidate;
    idx -= 1;
  }

  return current;
}
