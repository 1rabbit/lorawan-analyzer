import type { FastifyInstance, FastifyRequest } from 'fastify';
import { getChannels, getDownlinks, getOperators, getSpectrum, getSpreadingFactors, getSummary, getTimeSeries } from '../db/stats.js';
import { getDevicesOverDutyCycle } from '../db/duty-cycle.js';
import { getRecentPackets } from '../db/packets.js';
import { limitOf, packetFiltersOf, queryOf, scopeOf, text } from './params.js';

function date(value: unknown): Date | undefined {
  const parsed = new Date(text(value) ?? NaN);
  return isNaN(parsed.getTime()) ? undefined : parsed;
}

const gatewayScope = (request: FastifyRequest, hours?: number) =>
  scopeOf({ ...queryOf(request), gateway_id: (request.params as { gatewayId: string }).gatewayId }, hours);

// All of them take the same scope: hours, gateway_id or group_name, filter_mode and prefixes,
// source=chirpstack
export async function statsRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.get('/api/stats/summary', async (request) => getSummary(scopeOf(queryOf(request))));

  fastify.get('/api/stats/operators', async (request) => ({ operators: await getOperators(scopeOf(queryOf(request))) }));

  fastify.get('/api/stats/timeseries', async (request) => {
    const query = queryOf(request);
    return {
      data: await getTimeSeries(scopeOf(query), {
        from: date(query.from),
        to: date(query.to),
        interval: text(query.interval) ?? '1h',
        metric: text(query.metric) ?? 'packets',
        groupBy: text(query.group_by) ?? undefined,
      }),
    };
  });

  fastify.get('/api/stats/duty-cycle', async (request) => ({ stats: await getSpectrum(scopeOf(queryOf(request), 1)) }));

  // The devices over the limit of a European sub-band; null when the network does not use them
  fastify.get('/api/stats/duty-cycle/devices', async (request) => ({
    devices: await getDevicesOverDutyCycle(scopeOf(queryOf(request))),
  }));

  fastify.get('/api/stats/downlinks', async (request) => ({ stats: await getDownlinks(scopeOf(queryOf(request))) }));

  // By gateway ('all' for every one). The first one is the older name of /api/stats/duty-cycle.
  fastify.get('/api/spectrum/:gatewayId/duty-cycle', async (request) => ({ stats: await getSpectrum(gatewayScope(request, 1)) }));
  fastify.get('/api/spectrum/:gatewayId/channels', async (request) => ({ channels: await getChannels(gatewayScope(request)) }));
  fastify.get('/api/spectrum/:gatewayId/spreading-factors', async (request) => ({
    spreadingFactors: await getSpreadingFactors(gatewayScope(request)),
  }));

  // What the live feed shows first
  fastify.get('/api/packets/recent', async (request) => {
    const query = queryOf(request);
    return {
      packets: await getRecentPackets(scopeOf(query, 0), {
        limit: limitOf(query, 100),
        devAddr: text(query.dev_addr)?.toUpperCase(),
        ...packetFiltersOf(query),
      }),
    };
  });
}
