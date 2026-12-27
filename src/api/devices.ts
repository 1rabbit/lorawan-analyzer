import type { FastifyInstance } from 'fastify';
import {
  getChirpStackDevice, getDeviceActivity, getDeviceDistributions, getDeviceIntervals, getDeviceLoss, getDeviceProfile,
  getDeviceSignal, getDeviceTimeline, getDevices,
} from '../db/devices.js';
import { getDeviceDutyCycle } from '../db/duty-cycle.js';
import { getJoinEuis, getJoinEuiTimeline, getJoinRequests, getRecentPackets } from '../db/packets.js';
import { deviceOf, limitOf, queryOf, rssiOf, scopeOf } from './params.js';

export async function deviceRoutes(fastify: FastifyInstance): Promise<void> {
  // The devices of every gateway, or of a group; source=chirpstack: the ChirpStack ones
  fastify.get('/api/devices', async (request) => {
    const query = queryOf(request);
    return { devices: await getDevices(scopeOf(query), { limit: limitOf(query, 500), ...rssiOf(query) }) };
  });
  fastify.get('/api/cs-devices', async (request) => {
    const query = queryOf(request);
    return { devices: await getDevices(scopeOf({ ...query, source: 'chirpstack' }), { limit: limitOf(query, 10_000), ...rssiOf(query) }) };
  });

  fastify.get<{ Params: { id: string } }>('/api/cs-devices/by-eui/:id', async (request, reply) => {
    const device = await getChirpStackDevice(request.params.id.toUpperCase());
    return device ? { device } : reply.code(404).send({ error: 'Device not found' });
  });

  // One device: by DevAddr in the packets of the gateways, by DevEUI in ChirpStack's events
  for (const [path, chirpstack] of [['/api/devices/:id', false], ['/api/cs-devices/:id', true]] as const) {
    fastify.get(`${path}/profile`, async (request, reply) => {
      const profile = await getDeviceProfile(deviceOf(request, chirpstack));
      return profile ? { profile } : reply.code(404).send({ error: 'Device not found' });
    });
    fastify.get(`${path}/fcnt-timeline`, async (request) => ({ timeline: await getDeviceTimeline(deviceOf(request, chirpstack)) }));
    fastify.get(`${path}/intervals`, async (request) => getDeviceIntervals(deviceOf(request, chirpstack)));
    fastify.get(`${path}/signal-trends`, async (request) => ({ trends: await getDeviceSignal(deviceOf(request, chirpstack)) }));
    fastify.get(`${path}/distributions`, async (request) => ({ distributions: await getDeviceDistributions(deviceOf(request, chirpstack)) }));
    fastify.get(`${path}/packet-loss`, async (request) => ({ loss: await getDeviceLoss(deviceOf(request, chirpstack)) }));
    fastify.get(`${path}/duty-cycle`, async (request) => ({ bands: await getDeviceDutyCycle(deviceOf(request, chirpstack)) }));
    fastify.get(chirpstack ? `${path}/activity` : path, async (request) => ({ activity: await getDeviceActivity(deviceOf(request, chirpstack)) }));
  }

  fastify.get<{ Params: { id: string } }>('/api/cs-devices/:id/packets', async (request) => {
    const query = queryOf(request);
    const scope = scopeOf({ hours: query.hours, source: 'chirpstack' }, 0);
    return { packets: await getRecentPackets(scope, { limit: limitOf(query, 200), devEui: request.params.id.toUpperCase() }) };
  });

  // Join requests
  fastify.get('/api/joins', async (request) => {
    const query = queryOf(request);
    return { joins: await getJoinRequests(scopeOf(query), limitOf(query, 100)) };
  });
  fastify.get('/api/joins/by-eui', async (request) => ({ groups: await getJoinEuis(scopeOf(queryOf(request))) }));
  fastify.get<{ Params: { joinEui: string } }>('/api/joins/eui/:joinEui/timeline', async (request) => ({
    timeline: await getJoinEuiTimeline(scopeOf(queryOf(request)), request.params.joinEui.toUpperCase()),
  }));
}
