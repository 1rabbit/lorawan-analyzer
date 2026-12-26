import type { FastifyInstance } from 'fastify';
import {
  getTimeSeries,
  getDutyCycleStats,
  getDownlinkStats,
  getChannelDistribution,
  getSFDistribution,
  getSummaryStats,
  getOperatorStats,
  getRecentPackets,
  getCsSummaryStats,
  getCsOperatorStats,
  getCsTimeSeries,
  getCsDutyCycleStats,
  getCsChannelDistribution,
  getCsSFDistribution,
  getCsRecentPackets,
  getCsDownlinkStats,
  type DeviceFilter,
} from '../db/queries.js';
import { getDevicesOverDutyCycle } from '../db/duty-cycle.js';

// Parse prefixes string into DeviceFilter
function parseDeviceFilter(filterMode: string, prefixes?: string): DeviceFilter | undefined {
  if (filterMode === 'all' || !prefixes) return undefined;

  const parsedPrefixes = prefixes.split(',').map(p => {
    const [prefixHex, bitsStr] = p.split('/');
    const bits = parseInt(bitsStr || '32', 10);
    const prefix = parseInt(prefixHex, 16);
    const mask = bits === 0 ? 0 : (0xFFFFFFFF << (32 - bits)) >>> 0;
    return { prefix: (prefix & mask) >>> 0, mask };
  });

  if (filterMode === 'owned') {
    return { include: parsedPrefixes };
  } else if (filterMode === 'foreign') {
    return { exclude: parsedPrefixes };
  }
  return undefined;
}

export async function statsRoutes(fastify: FastifyInstance): Promise<void> {
  // Get summary stats
  fastify.get<{
    Querystring: { hours?: string; gateway_id?: string; filter_mode?: string; prefixes?: string; group_name?: string; source?: string };
  }>('/api/stats/summary', async (request) => {
    const hours = parseInt(request.query.hours ?? '24', 10);
    const source = request.query.source;
    if (source === 'chirpstack') {
      return getCsSummaryStats(hours, request.query.gateway_id);
    }
    const filterMode = request.query.filter_mode || 'all';
    const deviceFilter = parseDeviceFilter(filterMode, request.query.prefixes);
    const groupName = request.query.group_name || null;
    const stats = await getSummaryStats(hours, request.query.gateway_id, deviceFilter, groupName);
    return stats;
  });

  // Get operator stats
  fastify.get<{
    Querystring: { hours?: string; gateway_id?: string; filter_mode?: string; prefixes?: string; group_name?: string; source?: string };
  }>('/api/stats/operators', async (request) => {
    const hours = parseInt(request.query.hours ?? '24', 10);
    const source = request.query.source;
    if (source === 'chirpstack') {
      const operators = await getCsOperatorStats(hours, request.query.gateway_id);
      return { operators };
    }
    const filterMode = request.query.filter_mode || 'all';
    const deviceFilter = parseDeviceFilter(filterMode, request.query.prefixes);
    const groupName = request.query.group_name || null;
    const operators = await getOperatorStats(hours, request.query.gateway_id, deviceFilter, groupName);
    return { operators };
  });

  // Get recent packets for live stream initial load
  fastify.get<{
    Querystring: { limit?: string; gateway_id?: string; gateway_ids?: string; filter_mode?: string; prefixes?: string; packet_types?: string; dev_addr?: string; hours?: string; rssi_min?: string; rssi_max?: string; search?: string; source?: string };
  }>('/api/packets/recent', async (request) => {
    const limit = parseInt(request.query.limit ?? '100', 10);
    const source = request.query.source;
    if (source === 'chirpstack') {
      const packets = await getCsRecentPackets(limit, request.query.gateway_id);
      return { packets };
    }
    const filterMode = request.query.filter_mode || 'all';
    const deviceFilter = parseDeviceFilter(filterMode, request.query.prefixes);
    const packetTypes = request.query.packet_types ? request.query.packet_types.split(',') : undefined;
    const devAddr = request.query.dev_addr;
    const hours = request.query.hours ? parseInt(request.query.hours, 10) : undefined;
    const rssiMin = request.query.rssi_min ? parseInt(request.query.rssi_min, 10) : undefined;
    const rssiMax = request.query.rssi_max ? parseInt(request.query.rssi_max, 10) : undefined;
    const search = request.query.search && request.query.search.trim() ? request.query.search.trim() : undefined;
    const gatewayIds = request.query.gateway_ids ? request.query.gateway_ids.split(',').filter(Boolean) : undefined;
    const packets = await getRecentPackets(limit, request.query.gateway_id, deviceFilter, packetTypes, devAddr, hours, rssiMin, rssiMax, search, gatewayIds);
    return { packets };
  });

  // Get time series data for charts
  fastify.get<{
    Querystring: {
      from?: string;
      to?: string;
      interval?: string;
      metric?: string;
      group_by?: string;
      gateway_id?: string;
      filter_mode?: string;
      prefixes?: string;
      group_name?: string;
      source?: string;
    };
  }>('/api/stats/timeseries', async (request) => {
    const {
      from,
      to,
      interval = '1h',
      metric = 'packets',
      group_by,
      gateway_id,
      filter_mode = 'all',
      prefixes,
      group_name,
      source,
    } = request.query;

    const fromDate = from ? new Date(from) : new Date(Date.now() - 24 * 60 * 60 * 1000);
    const toDate = to ? new Date(to) : new Date();

    if (source === 'chirpstack') {
      const data = await getCsTimeSeries({
        from: fromDate,
        to: toDate,
        interval,
        metric: metric as 'packets' | 'airtime',
        gatewayId: gateway_id,
      });
      return { data };
    }

    const deviceFilter = parseDeviceFilter(filter_mode, prefixes);

    const data = await getTimeSeries({
      from: fromDate,
      to: toDate,
      interval,
      metric: metric as 'packets' | 'airtime',
      groupBy: group_by as 'gateway' | 'operator' | undefined,
      gatewayId: gateway_id,
      deviceFilter,
      groupName: group_name || null,
    });

    return { data };
  });

  // Get duty cycle stats (all gateways)
  fastify.get<{
    Querystring: { hours?: string; filter_mode?: string; prefixes?: string; gateway_id?: string; group_name?: string; source?: string };
  }>('/api/stats/duty-cycle', async (request) => {
    const hours = parseInt(request.query.hours ?? '1', 10);
    const source = request.query.source;
    if (source === 'chirpstack') {
      const stats = await getCsDutyCycleStats(hours, request.query.gateway_id);
      return { stats };
    }
    const filterMode = request.query.filter_mode || 'all';
    const deviceFilter = parseDeviceFilter(filterMode, request.query.prefixes);
    const groupName = request.query.group_name || null;
    const stats = await getDutyCycleStats(request.query.gateway_id || null, hours, deviceFilter, groupName);
    return { stats };
  });

  // Get the devices over the duty cycle limit of a European sub-band.
  // devices is null when the network does not use these sub-bands.
  fastify.get<{
    Querystring: { hours?: string; filter_mode?: string; prefixes?: string; gateway_id?: string; group_name?: string; source?: string };
  }>('/api/stats/duty-cycle/devices', async (request) => {
    const devices = await getDevicesOverDutyCycle({
      hours: parseInt(request.query.hours ?? '24', 10),
      gatewayId: request.query.gateway_id || null,
      groupName: request.query.group_name || null,
      filter: parseDeviceFilter(request.query.filter_mode || 'all', request.query.prefixes),
      known: request.query.source === 'chirpstack',
    });
    return { devices };
  });

  // Get duty cycle stats for a gateway (legacy endpoint)
  fastify.get<{
    Params: { gatewayId: string };
    Querystring: { hours?: string; filter_mode?: string; prefixes?: string };
  }>('/api/spectrum/:gatewayId/duty-cycle', async (request) => {
    const hours = parseInt(request.query.hours ?? '1', 10);
    const filterMode = request.query.filter_mode || 'all';
    const deviceFilter = parseDeviceFilter(filterMode, request.query.prefixes);
    const stats = await getDutyCycleStats(request.params.gatewayId, hours, deviceFilter);
    return { stats };
  });

  // Get channel distribution for a gateway
  fastify.get<{
    Params: { gatewayId: string };
    Querystring: { hours?: string; filter_mode?: string; prefixes?: string; group_name?: string; source?: string };
  }>('/api/spectrum/:gatewayId/channels', async (request) => {
    const hours = parseInt(request.query.hours ?? '24', 10);
    const source = request.query.source;
    if (source === 'chirpstack') {
      const channels = await getCsChannelDistribution(hours, request.params.gatewayId);
      return { channels };
    }
    const filterMode = request.query.filter_mode || 'all';
    const deviceFilter = parseDeviceFilter(filterMode, request.query.prefixes);
    const groupName = request.query.group_name || null;
    const channels = await getChannelDistribution(request.params.gatewayId, hours, deviceFilter, groupName);
    return { channels };
  });

  // Get spreading factor distribution for a gateway
  fastify.get<{
    Params: { gatewayId: string };
    Querystring: { hours?: string; filter_mode?: string; prefixes?: string; group_name?: string; source?: string };
  }>('/api/spectrum/:gatewayId/spreading-factors', async (request) => {
    const hours = parseInt(request.query.hours ?? '24', 10);
    const source = request.query.source;
    if (source === 'chirpstack') {
      const spreadingFactors = await getCsSFDistribution(hours, request.params.gatewayId);
      return { spreadingFactors };
    }
    const filterMode = request.query.filter_mode || 'all';
    const deviceFilter = parseDeviceFilter(filterMode, request.query.prefixes);
    const groupName = request.query.group_name || null;
    const spreadingFactors = await getSFDistribution(request.params.gatewayId, hours, deviceFilter, groupName);
    return { spreadingFactors };
  });

  // Get downlink and tx_ack stats
  fastify.get<{
    Querystring: { hours?: string; gateway_id?: string; group_name?: string; source?: string };
  }>('/api/stats/downlinks', async (request) => {
    const hours = parseInt(request.query.hours ?? '24', 10);
    if (request.query.source === 'chirpstack') {
      const stats = await getCsDownlinkStats(request.query.gateway_id || null, hours);
      return { stats };
    }
    const groupName = request.query.group_name || null;
    const stats = await getDownlinkStats(request.query.gateway_id || null, hours, groupName);
    return { stats };
  });
}
