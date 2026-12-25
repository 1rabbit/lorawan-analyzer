import type { FastifyInstance, FastifyRequest } from 'fastify';
import { gzip, createGzip } from 'node:zlib';
import { pipeline, type Readable } from 'node:stream';
import { promisify } from 'node:util';

// Short-lived cache of the read-only API answers, and gzip of the JSON.
//
// The dashboard asks a dozen aggregates every 30 s, each open tab again, and the answers
// over a day or a week barely move in that time while some cost seconds of Postgres.
// Identical requests that arrive together wait for the first one and share its answer.

const gzipAsync = promisify(gzip);

interface Entry {
  expires: number;
  body: string;
  gz: Buffer | null;
}

const MAX_ENTRIES = 500;
const MIN_GZIP_BYTES = 1024;
// A request that never answers must not hold the ones waiting for it
const INFLIGHT_TIMEOUT_MS = 30_000;

const cache = new Map<string, Entry>();
const inflight = new Map<string, Promise<void>>();
const release = new WeakMap<FastifyRequest, () => void>();
const served = new WeakSet<FastifyRequest>();

// Not cached: the WebSocket, what the user edits (operators, hide rules), the config,
// the session (one answer per user)
const UNCACHED = ['/api/session', '/api/live', '/api/operators', '/api/hide-rules', '/api/config'];

function isCacheable(request: FastifyRequest): boolean {
  const url = request.url;
  if (request.method !== 'GET' || !url.startsWith('/api/')) return false;
  if (UNCACHED.some(p => url.startsWith(p))) return false;
  // from/to carry the current time: such a URL never comes twice
  if (/[?&](from|to)=/.test(url)) return false;
  return true;
}

// The longer the window, the less a few seconds change the answer
function ttlMs(url: string): number {
  if (url.startsWith('/api/packets/recent')) return 3_000;
  const match = /[?&]hours=(\d+)/.exec(url);
  const hours = match ? parseInt(match[1], 10) : 24;
  if (hours <= 1) return 5_000;
  if (hours <= 24) return 20_000;
  return 120_000;
}

// The static files (scripts, styles, pages) leave as streams: gzipped on the way
const COMPRESSIBLE_STATIC = /^(text\/|application\/(javascript|json)|image\/svg)/;

function isStream(payload: unknown): payload is Readable {
  return typeof payload === 'object' && payload !== null && typeof (payload as Readable).pipe === 'function';
}

function acceptsGzip(request: FastifyRequest): boolean {
  const header = request.headers['accept-encoding'];
  return typeof header === 'string' && header.includes('gzip');
}

function prune(now: number): void {
  for (const [key, entry] of cache) {
    if (entry.expires <= now) cache.delete(key);
  }
  // Still full: drop the oldest (a Map keeps insertion order)
  for (const key of cache.keys()) {
    if (cache.size <= MAX_ENTRIES) break;
    cache.delete(key);
  }
}

function done(request: FastifyRequest): void {
  const fn = release.get(request);
  if (fn) {
    release.delete(request);
    fn();
  }
}

export function registerApiCache(fastify: FastifyInstance): void {
  fastify.addHook('onRequest', async (request, reply) => {
    if (!isCacheable(request)) return;
    const url = request.url;

    const pending = inflight.get(url);
    if (pending) await pending;

    const entry = cache.get(url);
    if (entry && entry.expires > Date.now()) {
      served.add(request);
      reply.header('content-type', 'application/json; charset=utf-8');
      reply.header('vary', 'Accept-Encoding');
      if (entry.gz && acceptsGzip(request)) {
        reply.header('content-encoding', 'gzip');
        reply.send(entry.gz);
      } else {
        reply.send(entry.body);
      }
      return reply;
    }

    // First to ask: the others wait for this one
    let resolve!: () => void;
    const promise = new Promise<void>(r => { resolve = r; });
    const timer = setTimeout(resolve, INFLIGHT_TIMEOUT_MS);
    timer.unref();
    inflight.set(url, promise);
    release.set(request, () => {
      clearTimeout(timer);
      if (inflight.get(url) === promise) inflight.delete(url);
      resolve();
    });
  });

  fastify.addHook('onSend', async (request, reply, payload) => {
    if (served.has(request)) return payload;
    if (!request.url.startsWith('/api/')) {
      if (
        isStream(payload) && reply.statusCode === 200 && acceptsGzip(request) &&
        !reply.hasHeader('content-encoding') &&
        COMPRESSIBLE_STATIC.test(String(reply.getHeader('content-type') ?? ''))
      ) {
        reply.header('content-encoding', 'gzip');
        reply.header('vary', 'Accept-Encoding');
        reply.removeHeader('content-length');
        const gz = createGzip();
        pipeline(payload, gz, () => {});
        return gz;
      }
      return payload;
    }
    if (!request.url.startsWith('/api/') || typeof payload !== 'string') {
      done(request);
      return payload;
    }

    try {
      const gz = payload.length >= MIN_GZIP_BYTES ? await gzipAsync(payload) : null;

      if (release.has(request) && reply.statusCode === 200) {
        const now = Date.now();
        cache.set(request.url, { expires: now + ttlMs(request.url), body: payload, gz });
        if (cache.size > MAX_ENTRIES) prune(now);
      }

      if (gz && acceptsGzip(request)) {
        reply.header('content-encoding', 'gzip');
        reply.header('vary', 'Accept-Encoding');
        reply.removeHeader('content-length');
        return gz;
      }
      return payload;
    } finally {
      done(request);
    }
  });

  // An answer that never reaches onSend (a handler that throws goes through onSend with
  // the error body, a client that leaves does not)
  fastify.addHook('onResponse', async (request) => {
    done(request);
  });
}
