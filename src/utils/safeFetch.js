'use strict';

// SSRF-safe fetcher used for every bot-side download of an image/file URL
// (shop media, role images, rank/avatar CDN fetches, relay attachments).
//
// Protections:
// - only http/https, only ports 80/443 (override with allowedPorts)
// - URL credentials (user:pass@host) rejected
// - localhost / .local / .internal / single-label hostnames rejected
// - every DNS answer checked; private, loopback, link-local, CGNAT, metadata,
//   multicast, reserved and documentation ranges are refused (IPv4 + IPv6,
//   including IPv4-mapped/translated, NAT64 and 6to4 forms)
// - DNS result is pinned into the socket (the request connects to the exact
//   address that was validated), closing the DNS-rebinding window
// - redirects are followed manually and every hop is re-validated
// - hard timeout and maximum response size

const http = require('http');
const https = require('https');
const dns = require('dns');
const net = require('net');

const DEFAULT_TIMEOUT_MS = 15000;
const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;
const DEFAULT_MAX_REDIRECTS = 3;
const DEFAULT_PORTS = [80, 443];
const USER_AGENT = 'GoazBot-safe-fetch/1.0';

class SafeFetchError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'SafeFetchError';
    this.code = code || 'ERR_SAFE_FETCH';
  }
}

function ipv4Octets(ip) {
  const parts = String(ip || '').split('.');
  if (parts.length !== 4) return null;
  const out = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    out.push(n);
  }
  return out;
}

function isBlockedIpv4(ip) {
  const o = ipv4Octets(ip);
  if (!o) return true;
  const [a, b, c] = o;
  if (a === 0) return true; // 0.0.0.0/8 "this network"
  if (a === 10) return true; // private
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local + cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // private
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0.0/24, TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // deprecated 6to4 relay anycast
  if (a === 192 && b === 168) return true; // private
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast (224/4) + reserved/broadcast (240/4)
  return false;
}

function isBlockedIpv4Groups(hi, lo) {
  const a = (hi >> 8) & 0xff;
  const b = hi & 0xff;
  const c = (lo >> 8) & 0xff;
  const d = lo & 0xff;
  return isBlockedIpv4(`${a}.${b}.${c}.${d}`);
}

// Parses an IPv6 literal (compressed or full, optionally with an embedded
// dotted-quad IPv4 tail) into eight 16-bit groups. Returns null if invalid.
function parseIpv6Groups(ip) {
  let addr = String(ip || '').toLowerCase();
  const zone = addr.indexOf('%');
  if (zone >= 0) addr = addr.slice(0, zone);
  if (!addr) return null;
  if (addr.includes('.')) {
    const lastColon = addr.lastIndexOf(':');
    if (lastColon < 0) return null;
    const v4 = ipv4Octets(addr.slice(lastColon + 1));
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    addr = `${addr.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = addr.split('::');
  if (halves.length > 2) return null;
  const parse = (s) => (s ? s.split(':') : []);
  const head = parse(halves[0]);
  const tail = halves.length === 2 ? parse(halves[1]) : [];
  for (const g of [...head, ...tail]) if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
  let groups;
  if (halves.length === 2) {
    const fill = 8 - head.length - tail.length;
    if (fill < 0) return null;
    groups = [...head, ...new Array(fill).fill('0'), ...tail];
  } else {
    if (head.length !== 8) return null;
    groups = head;
  }
  return groups.map((g) => parseInt(g, 16));
}

function isBlockedIpv6(ip) {
  const g = parseIpv6Groups(ip);
  if (!g) return true; // unparseable -> refuse
  // IPv4-mapped ::ffff:a.b.c.d and IPv4-translated ::ffff:0:a.b.c.d
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
    return isBlockedIpv4Groups(g[6], g[7]);
  }
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0) {
    return isBlockedIpv4Groups(g[6], g[7]);
  }
  // NAT64 well-known prefix 64:ff9b::/96 -> classify the embedded IPv4
  if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
    return isBlockedIpv4Groups(g[6], g[7]);
  }
  // Local-use NAT64 64:ff9b:1::/48
  if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 1) return true;
  // Deprecated IPv4-compatible ::/96, unspecified ::, loopback ::1, IPv4-compatible private
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) return true;
  // 6to4 2002::/16 embeds the IPv4 address in groups 1-2
  if (g[0] === 0x2002) return isBlockedIpv4Groups(g[1], g[2]);
  // Teredo 2001:0::/32
  if (g[0] === 0x2001 && g[1] === 0x0000) return true;
  // Only global unicast 2000::/3 is allowed from here on.
  if ((g[0] & 0xe000) !== 0x2000) return true;
  // Documentation 2001:db8::/32 and 3fff::/20
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true;
  if (g[0] === 0x3fff && (g[1] & 0xf000) === 0) return true;
  // Benchmarking 2001:2::/48
  if (g[0] === 0x2001 && g[1] === 0x0002 && g[2] === 0x0000) return true;
  // ORCHID / ORCHIDv2 2001:10::/28 and 2001:20::/28
  if (g[0] === 0x2001 && (g[1] & 0xfff0) === 0x0010) return true;
  if (g[0] === 0x2001 && (g[1] & 0xfff0) === 0x0020) return true;
  // IETF protocol assignments: PCP anycast 2001:1::1, TURN anycast 2001:1::2, AMT 2001:3::/32
  if (g[0] === 0x2001 && g[1] === 0x0001 && g[2] === 0 && (g[3] === 1 || g[3] === 2)) return true;
  if (g[0] === 0x2001 && g[1] === 0x0003) return true;
  return false;
}

// True when the address is NOT a safe public destination.
function isBlockedAddress(ip) {
  const raw = String(ip || '')
    .trim()
    .replace(/^\[|\]$/g, '');
  const version = net.isIP(raw);
  if (version === 4) return isBlockedIpv4(raw);
  if (version === 6) return isBlockedIpv6(raw);
  return true;
}

function isBlockedHostname(hostname) {
  const host = String(hostname || '')
    .toLowerCase()
    .replace(/\.+$/, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (
    host.endsWith('.local') ||
    host.endsWith('.localdomain') ||
    host.endsWith('.internal') ||
    host.endsWith('.home.arpa')
  )
    return true;
  if (host === 'metadata' || host === 'metadata.google.internal' || host === 'instance-data') return true;
  // A public internet hostname always has at least one dot.
  if (!host.includes('.') && !host.includes(':')) return true;
  return false;
}

// Synchronous URL checks (no DNS). Throws SafeFetchError on anything unsafe.
function validateHttpUrl(rawUrl, { allowedPorts = DEFAULT_PORTS } = {}) {
  let url;
  try {
    url = new URL(String(rawUrl));
  } catch (_) {
    throw new SafeFetchError('Invalid URL', 'ERR_INVALID_URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new SafeFetchError(`Blocked URL protocol: ${url.protocol}`, 'ERR_UNSAFE_URL');
  }
  if (url.username || url.password) {
    throw new SafeFetchError('URL credentials are not allowed', 'ERR_UNSAFE_URL');
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!hostname) throw new SafeFetchError('URL has no hostname', 'ERR_UNSAFE_URL');
  const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
  const ports = (allowedPorts || DEFAULT_PORTS).map(Number).filter((p) => Number.isInteger(p) && p > 0 && p <= 65535);
  if (!ports.includes(port)) {
    throw new SafeFetchError(`Blocked URL port: ${port}`, 'ERR_UNSAFE_URL');
  }
  const family = net.isIP(hostname);
  if (family) {
    if (isBlockedAddress(hostname)) {
      throw new SafeFetchError(`Blocked private or reserved address: ${hostname}`, 'ERR_UNSAFE_URL');
    }
  } else if (isBlockedHostname(hostname)) {
    throw new SafeFetchError(`Blocked internal hostname: ${hostname}`, 'ERR_UNSAFE_URL');
  }
  return { url, hostname, port, ipLiteral: family ? hostname : null, family: family || 0 };
}

async function defaultLookup(hostname) {
  const res = await dns.promises.lookup(hostname, { all: true, verbatim: true });
  return Array.isArray(res) ? res : [res];
}

// Validates URL + every resolved address. Returns the resolved/pinned list.
async function assertSafeHttpUrl(rawUrl, { lookup = defaultLookup, allowedPorts = DEFAULT_PORTS } = {}) {
  const info = validateHttpUrl(rawUrl, { allowedPorts });
  if (info.ipLiteral) {
    return {
      url: info.url,
      hostname: info.hostname,
      port: info.port,
      addresses: [{ address: info.ipLiteral, family: info.family }],
    };
  }
  let resolved;
  try {
    resolved = await lookup(info.hostname);
  } catch (_) {
    throw new SafeFetchError(`Could not resolve host: ${info.hostname}`, 'ERR_DNS');
  }
  const list = (Array.isArray(resolved) ? resolved : [resolved])
    .filter(Boolean)
    .map((r) =>
      typeof r === 'string'
        ? { address: r, family: net.isIP(r) }
        : { address: String(r.address || ''), family: r.family || net.isIP(r.address) },
    );
  if (!list.length) throw new SafeFetchError(`Could not resolve host: ${info.hostname}`, 'ERR_DNS');
  for (const entry of list) {
    if (!entry.address || !net.isIP(entry.address) || isBlockedAddress(entry.address)) {
      throw new SafeFetchError(`Blocked non-public address for ${info.hostname}`, 'ERR_UNSAFE_URL');
    }
  }
  // Prefer IPv4 when both families are returned: many VPS hosts have no IPv6
  // route, and every address in `list` has already been validated.
  list.sort((a, b) => (a.family === 4 ? 0 : 1) - (b.family === 4 ? 0 : 1));
  return { url: info.url, hostname: info.hostname, port: info.port, addresses: list };
}

function defaultRequest({ url, address, family, timeoutMs, maxBytes, headers }) {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === 'https:' ? https : http;
    const host = url.hostname.replace(/^\[|\]$/g, '');
    let settled = false;
    let timer = null;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      fn(value);
    };
    // Pin the socket to the already-validated address (no second DNS lookup).
    const pinnedLookup = (hostname, options, callback) => {
      if (typeof options === 'function') {
        callback = options;
        options = {};
      }
      if (options && options.all) return callback(null, [{ address, family }]);
      return callback(null, address, family);
    };
    let req;
    try {
      const options = {
        protocol: url.protocol,
        hostname: host,
        port: url.port || undefined,
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        headers: { 'user-agent': USER_AGENT, accept: '*/*', ...(headers || {}) },
        lookup: pinnedLookup,
        timeout: timeoutMs,
      };
      if (url.protocol === 'https:' && !net.isIP(host)) options.servername = host;
      req = lib.request(options, (res) => {
        const statusCode = res.statusCode || 0;
        if (statusCode >= 300 && statusCode < 400 && res.headers && res.headers.location) {
          res.resume();
          return finish(resolve, { statusCode, headers: res.headers, body: Buffer.alloc(0) });
        }
        const declared = Number(res.headers && res.headers['content-length']);
        if (Number.isFinite(declared) && declared > maxBytes) {
          res.resume();
          req.destroy();
          return finish(reject, new SafeFetchError('Response too large', 'ERR_TOO_LARGE'));
        }
        const chunks = [];
        let total = 0;
        res.on('data', (chunk) => {
          total += chunk.length;
          if (total > maxBytes) {
            req.destroy();
            return finish(reject, new SafeFetchError('Response too large', 'ERR_TOO_LARGE'));
          }
          chunks.push(chunk);
        });
        res.on('end', () => finish(resolve, { statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on('error', (err) => finish(reject, err));
      });
    } catch (err) {
      return finish(reject, err);
    }
    req.on('timeout', () => {
      req.destroy(new SafeFetchError(`Request timed out after ${timeoutMs}ms`, 'ERR_TIMEOUT'));
    });
    req.on('error', (err) => finish(reject, err));
    // Hard wall-clock timeout: the socket timeout above only catches inactivity.
    timer = setTimeout(() => {
      try {
        req.destroy(new SafeFetchError(`Request timed out after ${timeoutMs}ms`, 'ERR_TIMEOUT'));
      } catch (_) {
        /* ignore */
      }
      finish(reject, new SafeFetchError(`Request timed out after ${timeoutMs}ms`, 'ERR_TIMEOUT'));
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    req.end();
  });
}

// Fetches a URL into a Buffer after SSRF validation. Redirects are re-validated.
async function safeFetchBuffer(rawUrl, options = {}) {
  const {
    lookup = defaultLookup,
    request = defaultRequest,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxBytes = DEFAULT_MAX_BYTES,
    maxRedirects = DEFAULT_MAX_REDIRECTS,
    allowedPorts = DEFAULT_PORTS,
    headers,
  } = options;
  const hopLimit = Math.max(0, Math.min(10, Math.floor(Number(maxRedirects) || 0)));
  let current = String(rawUrl);
  for (let hop = 0; hop <= hopLimit; hop += 1) {
    const target = await assertSafeHttpUrl(current, { lookup, allowedPorts });
    // Try each validated address in order (IPv4 first). Only connection-level
    // failures fall through to the next address; SafeFetchError stops at once.
    let res = null;
    let connectError = null;
    for (const pinned of target.addresses) {
      try {
        res = await request({
          url: target.url,
          address: pinned.address,
          family: pinned.family,
          timeoutMs,
          maxBytes,
          headers,
        });
        connectError = null;
        break;
      } catch (err) {
        if (err instanceof SafeFetchError) throw err;
        connectError = err;
      }
    }
    if (connectError) throw connectError;
    const status = Number(res && res.statusCode) || 0;
    const location = res && res.headers && res.headers.location;
    if (status >= 300 && status < 400 && location) {
      if (hop === hopLimit) throw new SafeFetchError('Too many redirects', 'ERR_TOO_MANY_REDIRECTS');
      let next;
      try {
        next = new URL(String(location), target.url).href;
      } catch (_) {
        throw new SafeFetchError('Invalid redirect URL', 'ERR_INVALID_REDIRECT');
      }
      current = next;
      continue;
    }
    if (status < 200 || status >= 300) {
      throw new SafeFetchError(`HTTP ${status} while fetching ${target.hostname}`, 'ERR_HTTP_STATUS');
    }
    const body = Buffer.isBuffer(res && res.body) ? res.body : Buffer.from((res && res.body) || '');
    if (body.length > maxBytes) throw new SafeFetchError('Response too large', 'ERR_TOO_LARGE');
    return body;
  }
  throw new SafeFetchError('Too many redirects', 'ERR_TOO_MANY_REDIRECTS');
}

module.exports = {
  SafeFetchError,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_REDIRECTS,
  DEFAULT_PORTS,
  isBlockedIpv4,
  isBlockedIpv6,
  isBlockedAddress,
  isBlockedHostname,
  validateHttpUrl,
  defaultLookup,
  assertSafeHttpUrl,
  defaultRequest,
  safeFetchBuffer,
};
