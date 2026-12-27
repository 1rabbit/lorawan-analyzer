import type { FastifyInstance, FastifyRequest } from 'fastify';
import { getChirpStackGateways, getGateways } from '../db/gateways.js';
import { getDevices } from '../db/devices.js';
import { getOperators } from '../db/stats.js';
import { limitOf, queryOf, rssiOf, scopeOf } from './params.js';

type ById = { Params: { id: string } };

// The gateway of the path, 'all' for every one
const gatewayScope = (request: FastifyRequest) =>
  scopeOf({ ...queryOf(request), gateway_id: (request.params as { id: string }).id });

export async function gatewayRoutes(fastify: FastifyInstance): Promise<void> {
  // gateway_id: this one is listed even if it heard almost nothing
  fastify.get('/api/gateways', async (request) => {
    const { hours, gatewayId } = scopeOf(queryOf(request));
    return { gateways: await getGateways(hours, { also: gatewayId }) };
  });

  // Its figures over the last 24 hours
  fastify.get<ById>('/api/gateways/:id', async (request, reply) => {
    const [gateway] = await getGateways(24, { only: request.params.id });
    return gateway ? { gateway } : reply.code(404).send({ error: 'Gateway not found' });
  });

  fastify.get('/api/gateways/:id/operators', async (request) => ({ operators: await getOperators(gatewayScope(request)) }));

  // The same for the tree of the dashboard
  fastify.get('/api/gateways/:id/tree', async (request) => {
    const operators = await getOperators(gatewayScope(request));
    return {
      operators: operators.map(o => ({
        operator: o.operator, device_count: o.unique_devices, packet_count: o.packet_count, airtime_ms: o.total_airtime_ms,
      })),
    };
  });

  fastify.get('/api/gateways/:id/devices', async (request) => {
    const query = queryOf(request);
    return { devices: await getDevices(gatewayScope(request), { limit: limitOf(query, 100), ...rssiOf(query) }) };
  });

  fastify.get<{ Params: { id: string; operator: string } }>('/api/gateways/:id/operators/:operator/devices', async (request) => ({
    devices: await getDevices(gatewayScope(request), { limit: limitOf(queryOf(request), 50), operator: request.params.operator }),
  }));

  // The gateways that heard ChirpStack devices, with the packets of these devices
  fastify.get('/api/cs-gateway-ids', async (request) => ({
    gateways: await getChirpStackGateways(scopeOf(queryOf(request)).hours),
  }));
}
