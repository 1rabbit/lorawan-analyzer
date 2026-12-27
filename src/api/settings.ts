import type { FastifyInstance } from 'fastify';
import type { MyDeviceRange } from '../types.js';
import {
  addCustomOperator, addHideRule, deleteCustomOperator, deleteHideRule, getCustomOperators, getHideRules,
} from '../db/settings.js';
import { hasChirpStackDevices } from '../db/devices.js';
import { getOperatorColors, parsePrefix } from '../operators/prefixes.js';
import { integer, text } from './params.js';

export interface Settings {
  knownDevices: MyDeviceRange[];
  reloadOperators(): Promise<void>;     // after a change: those of the database and of config.toml
}

type ById = { Params: { id: string } };
type Body = { Body: Record<string, unknown> | null };

export async function settingsRoutes(fastify: FastifyInstance, { knownDevices, reloadOperators }: Settings): Promise<void> {
  fastify.get('/api/config/my-devices', async () => ({ ranges: knownDevices }));
  fastify.get('/api/config/operator-colors', async () => getOperatorColors());
  fastify.get('/api/config/cs-mode-available', async () => ({ available: await hasChirpStackDevices() }));

  fastify.get('/api/operators', async () => ({ operators: await getCustomOperators() }));

  fastify.post<Body>('/api/operators', async (request, reply) => {
    const prefix = text(request.body?.prefix);
    const name = text(request.body?.name);
    if (!prefix || !name) return reply.code(400).send({ error: 'prefix and name are required' });
    if (!parsePrefix(prefix)) return reply.code(400).send({ error: 'prefix must be a DevAddr and its bits, like 26000000/7' });
    // Before the built-in networks, like those of config.toml
    const id = await addCustomOperator({ prefix, name, priority: integer(request.body?.priority, 100, -1000, 1000) });
    await reloadOperators();
    return { id };
  });

  fastify.delete<ById>('/api/operators/:id', async (request) => {
    await deleteCustomOperator(integer(request.params.id, 0, 0, 2 ** 31 - 1));
    await reloadOperators();
    return { success: true };
  });

  fastify.get('/api/hide-rules', async () => ({ rules: await getHideRules() }));

  fastify.post<Body>('/api/hide-rules', async (request, reply) => {
    const { type } = request.body ?? {};
    const prefix = text(request.body?.prefix);
    if (!type || !prefix) return reply.code(400).send({ error: 'type and prefix are required' });
    if (type !== 'dev_addr' && type !== 'join_eui') return reply.code(400).send({ error: 'type must be dev_addr or join_eui' });
    return { id: await addHideRule({ type, prefix, description: text(request.body?.description) ?? undefined }) };
  });

  fastify.delete<ById>('/api/hide-rules/:id', async (request) => {
    await deleteHideRule(integer(request.params.id, 0, 0, 2 ** 31 - 1));
    return { success: true };
  });
}
