import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createHash, createHmac, scryptSync, timingSafeEqual } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import hubDoor from './hub-door.cjs';

// Optional login. AUTH_USERS="user:password,other:password" turns it on; unset or empty,
// everything stays public.
//
// The session is a signed cookie, nothing is stored: it survives a restart, and its key
// comes from the password, so changing a password ends that user's sessions.
//
// HUB_PUBLIC_KEY adds the door of the hub, the one login of all our apps: a ticket it
// signed, good for 30 seconds and once, opens the usual session of the first user.

const COOKIE = 'analyzer_session';
const DAY_SECONDS = 24 * 3600;
const FAILED_LOGIN_DELAY_MS = 1000;

// What the login page itself needs; everything else asks for a session
const PUBLIC_PATHS = new Set(['/login', '/style.css', '/tailwind.css']);

interface User {
  password: string;
  key: Buffer;
}

type Users = Map<string, User>;

export function parseAuthUsers(value: string | undefined): Users {
  const users: Users = new Map();
  if (!value?.trim()) return users;
  for (const entry of value.split(',')) {
    const colon = entry.indexOf(':');
    const name = entry.slice(0, colon).trim();
    const password = entry.slice(colon + 1).trim();
    // Never fall back to public because of a typo (and never print the entry: it may be a password)
    if (colon < 0 || !name || !password) {
      throw new Error('AUTH_USERS is invalid, expected "user:password" or "user:password,other:password"');
    }
    users.set(name, { password, key: scryptSync(password, `lorawan-analyzer:${name}`, 32) });
  }
  return users;
}

function sameText(a: string, b: string): boolean {
  const digest = (s: string) => createHash('sha256').update(s).digest();
  return timingSafeEqual(digest(a), digest(b));
}

function checkPassword(users: Users, name: string, password: string): boolean {
  const user = users.get(name);
  return sameText(password, user?.password ?? '') && user !== undefined;
}

function sign(user: User, payload: string): string {
  return createHmac('sha256', user.key).update(payload).digest('base64url');
}

function createToken(name: string, user: User, seconds: number): string {
  const expires = Math.floor(Date.now() / 1000) + seconds;
  const payload = `${Buffer.from(name).toString('base64url')}.${expires}`;
  return `${payload}.${sign(user, payload)}`;
}

function userFromCookie(users: Users, request: FastifyRequest): string | null {
  for (const part of (request.headers.cookie ?? '').split(';')) {
    const [key, token] = part.trim().split('=');
    if (key !== COOKIE || !token) continue;
    const [name64, expires, signature] = token.split('.');
    if (!name64 || !expires || !signature) continue;
    const name = Buffer.from(name64, 'base64url').toString();
    const user = users.get(name);
    if (user && sameText(signature, sign(user, `${name64}.${expires}`)) && Number(expires) > Date.now() / 1000) {
      return name;
    }
  }
  return null;
}

// No Path: the browser takes the folder of /login, so it also holds behind a proxy
// that serves the analyzer under a sub-path
function cookieHeader(request: FastifyRequest, value: string, maxAge: number): string {
  const secure = request.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  return `${COOKIE}=${value}; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure}`;
}

// To be called before anything that may answer a request (cache, static files, routes)
export function registerAuth(fastify: FastifyInstance, users: Users, hubKey?: string): void {
  const sessionUser = new WeakMap<FastifyRequest, string>();

  // Tells the pages who is logged in (null: login disabled)
  fastify.get('/api/session', async (request) => ({ user: sessionUser.get(request) ?? null }));

  if (users.size === 0) {
    console.log('Login disabled (AUTH_USERS not set): the dashboard is public');
    return;
  }
  console.log(`Login enabled for: ${[...users.keys()].join(', ')}`);

  // Sent again at each page: the session ends this long after the last visit. With the hub,
  // which stays signed in, the longest that Chrome keeps
  const sessionSeconds = (hubKey ? 400 : 30) * DAY_SECONDS;
  const openSession = (request: FastifyRequest, reply: FastifyReply, name: string) => {
    reply.header('set-cookie', cookieHeader(request, createToken(name, users.get(name)!, sessionSeconds), sessionSeconds));
  };

  fastify.addHook('onRequest', async (request, reply) => {
    const path = request.url.split('?')[0];
    if (PUBLIC_PATHS.has(path) || (hubKey && path === '/hub')) return;
    const page = request.method === 'GET' && /^\/([\w-]+\.html)?$/.test(path);

    let name = userFromCookie(users, request);
    if (name && page) openSession(request, reply, name);

    // Scripts: curl -u user:password
    const basic = /^Basic (.+)$/i.exec(request.headers.authorization ?? '');
    if (!name && basic) {
      const [, user, password] = /^([^:]*):(.*)$/s.exec(Buffer.from(basic[1], 'base64').toString()) ?? [];
      if (user && checkPassword(users, user, password)) name = user;
      else await sleep(FAILED_LOGIN_DELAY_MS);
    }

    if (name) {
      sessionUser.set(request, name);
      return;
    }

    // Pages go to the login, relative for the sub-path of a proxy; the rest gets a 401
    if (page) {
      const next = request.url.slice(1);
      return reply.redirect(next ? `login?next=${encodeURIComponent(next)}` : 'login');
    }
    return reply.code(401).send({ error: 'Login required' });
  });

  fastify.get('/login', (_request, reply) => reply.sendFile('login.html'));

  fastify.post<{ Body: { username?: unknown; password?: unknown } | null }>('/login', async (request, reply) => {
    const { username, password } = request.body ?? {};
    const user = typeof username === 'string' ? users.get(username) : undefined;
    if (typeof username !== 'string' || typeof password !== 'string' || !user || !checkPassword(users, username, password)) {
      await sleep(FAILED_LOGIN_DELAY_MS);
      return reply.code(401).send({ error: 'Wrong username or password' });
    }
    openSession(request, reply, username);
    return { user: username };
  });

  fastify.post('/logout', async (request, reply) => {
    reply.header('set-cookie', cookieHeader(request, '', 0));
    return { user: null };
  });

  if (!hubKey) return;
  const checkTicket = hubDoor({ app: 'analyzer', key: hubKey });
  const [firstUser] = users.keys();
  console.log(`Hub door open, as ${firstUser}`);

  fastify.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 4096 },
    (_request, body, done) => done(null, new URLSearchParams(body as string)));

  // Right or wrong, to the home page: without a session it shows the login
  fastify.post('/hub', async (request, reply) => {
    const ticket = request.body instanceof URLSearchParams ? request.body.get('ticket') : null;
    if (ticket && checkTicket(ticket)) openSession(request, reply, userFromCookie(users, request) ?? firstUser);
    return reply.redirect('./', 303);
  });
}
