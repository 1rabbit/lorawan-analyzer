import Fastify, { type FastifyError } from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import { resolve } from 'node:path';
import { gatewayRoutes } from './gateways.js';
import { deviceRoutes } from './devices.js';
import { statsRoutes } from './stats.js';
import { settingsRoutes, type Settings } from './settings.js';
import { registerApiCache } from './cache.js';
import { parseAuthUsers, registerAuth } from './auth.js';
import { packetFiltersOf, queryOf, scopeOf } from './params.js';
import { addLiveClient } from '../websocket/live.js';

export async function startApi(bind: string, settings: Settings): Promise<void> {
  const fastify = Fastify({ logger: false });

  fastify.setErrorHandler<FastifyError>((err, request, reply) => {
    const status = err.statusCode ?? 500;
    if (status < 500) return reply.code(status).send({ error: err.message });
    console.error(`${request.method} ${request.url}:`, err);
    return reply.code(status).send({ error: 'Internal error' });
  });

  await fastify.register(fastifyWebsocket);

  // Login, if AUTH_USERS is set: before the cache, which answers by itself
  registerAuth(fastify, parseAuthUsers(process.env.AUTH_USERS), process.env.HUB_PUBLIC_KEY);

  // Short cache and gzip of the API answers (hooks on the root: they apply to every route)
  registerApiCache(fastify);

  await fastify.register(fastifyStatic, { root: resolve('public') });

  await fastify.register(gatewayRoutes);
  await fastify.register(deviceRoutes);
  await fastify.register(statsRoutes);
  await fastify.register(settingsRoutes, settings);

  // Live feed: every gateway, or the one of the path
  for (const path of ['/api/live', '/api/live/:id']) {
    fastify.get(path, { websocket: true }, (socket, request) => {
      const query = queryOf(request);
      const { id } = request.params as { id?: string };
      addLiveClient(socket, scopeOf({ ...query, gateway_id: id ?? query.gateway_id }), packetFiltersOf(query));
    });
  }

  const [host, port] = bind.split(':');
  await fastify.listen({ host, port: Number(port) });
  console.log(`API server listening on ${bind}`);
}
