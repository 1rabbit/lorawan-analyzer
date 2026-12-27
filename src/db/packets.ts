import { query } from './index.js';
import { gatewayCondition, isHourly, packetFilterCondition, quote, quoteList, since, traffic } from './sql.js';
import { findGateways, getGatewayMeta } from './gateways.js';
import type { Scope } from '../types.js';
import type { Session } from '../session/tracker.js';

// The packets themselves: the last ones, and the join requests

export interface RecentOptions {
  limit: number;
  packetTypes?: string[] | null;
  gatewayIds?: string[] | null;
  devAddr?: string | null;        // with the answers of the gateways to its downlinks
  devEui?: string | null;
  rssiMin?: number | null;
  rssiMax?: number | null;
  search?: string | null;
}

// The hours of the scope are 0 when none was asked
export async function getRecentPackets(scope: Scope, options: RecentOptions): Promise<Array<Record<string, unknown>>> {
  const { limit, packetTypes, gatewayIds, devAddr, devEui, rssiMin = null, rssiMax = null, search } = options;
  const { chirpstack } = scope;
  // Of ChirpStack's events only the uplinks are kept
  if (chirpstack && packetTypes && !packetTypes.includes('data')) return [];

  const conditions: string[] = [];
  if (scope.hours) conditions.push(since(scope.hours));

  const gateways = gatewayIds ? `gateway_id IN ${quoteList(gatewayIds)}` : gatewayCondition(scope);
  if (gateways && chirpstack) {
    const hours = scope.hours || 24;
    conditions.push(`dev_addr IN (SELECT dev_addr FROM packets${isHourly(hours) ? '_device_hourly' : ''}
      WHERE ${gateways} AND ${since(hours, isHourly(hours))})`);
  } else if (gateways) {
    conditions.push(gateways);
  }

  if (devEui) conditions.push(`dev_eui = ${quote(devEui)}`);
  if (devAddr) {
    conditions.push(`(dev_addr = ${quote(devAddr)} OR (packet_type = 'tx_ack' AND f_cnt IN (
      SELECT f_cnt FROM packets WHERE dev_addr = ${quote(devAddr)} AND packet_type = 'downlink'
        ${scope.hours ? `AND ${since(scope.hours)}` : ''})))`);
  }

  const rssi = [
    ...(rssiMin === null ? [] : [`rssi >= ${rssiMin}`]),
    ...(rssiMax === null ? [] : [`rssi <= ${rssiMax}`]),
  ].join(' AND ');
  if (rssi) conditions.push(chirpstack ? rssi : `(packet_type IN ('tx_ack', 'downlink') OR (${rssi}))`);

  if (!chirpstack && scope.filter) conditions.push(packetFilterCondition(scope.filter));
  if (!chirpstack && packetTypes) conditions.push(`packet_type IN ${quoteList(packetTypes)}`);
  if (search) conditions.push(await searchCondition(search, chirpstack));

  const packets = await query<Record<string, unknown>>(`
    SELECT timestamp, ${chirpstack ? 'device_name, application_id' : 'gateway_id, packet_type, join_eui'},
      dev_addr, dev_eui, operator, frequency, spreading_factor, bandwidth, rssi, snr, payload_size, airtime_us,
      f_cnt, f_port, confirmed
    FROM ${chirpstack ? 'cs_packets' : 'packets'}
    ${conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''}
    ORDER BY timestamp DESC
    LIMIT ${limit}
  `);
  return chirpstack ? packets : packets.map(p => ({ ...p, gateway_name: getGatewayMeta(p.gateway_id as string)?.name ?? null }));
}

// DevAddr and EUIs are stored in uppercase: a plain LIKE. The gateways, operators and names of
// devices are few: found first, then matched by value (an ILIKE on each packet took 2.5 s).
async function searchCondition(search: string, chirpstack: boolean): Promise<string> {
  const like = (text: string) => quote(`%${text.replace(/[\\%_]/g, '\\$&')}%`);
  const conditions = ['dev_addr', 'dev_eui', ...(chirpstack ? [] : ['join_eui'])]
    .map(column => `${column} LIKE ${like(search.toUpperCase())}`);

  if (chirpstack) {
    const devices = await query<{ dev_eui: string }>(`
      SELECT dev_eui FROM cs_devices WHERE CONCAT_WS(' ', device_name, application_name, application_id) ILIKE ${like(search)}`);
    if (devices.length > 0) conditions.push(`dev_eui IN ${quoteList(devices.map(d => d.dev_eui))}`);
  } else {
    const gateways = findGateways(search);
    if (gateways.length > 0) conditions.push(`gateway_id IN ${quoteList(gateways)}`);
    const operators = await query<{ operator: string }>(
      `SELECT DISTINCT operator FROM packets_device_hourly WHERE operator ILIKE ${like(search)}`);
    if (operators.length > 0) conditions.push(`operator IN ${quoteList(operators.map(o => o.operator))}`);
  }
  return `(${conditions.join(' OR ')})`;
}

// ---- Join requests ----

// Each one once, by the first gateway asked for that heard it: another one within 2 s is the
// same (see session/copies.ts), a device waits longer before it tries again. ChirpStack's
// events do not tell them: they always come from the packets of the gateways.
function joinRequests(scope: Scope): string {
  const t = traffic({ ...scope, chirpstack: false }, false);
  return `(
    SELECT * FROM (
      SELECT timestamp, gateway_id, join_eui, dev_eui, operator, rssi, snr,
        timestamp - LAG(timestamp) OVER (PARTITION BY dev_eui ORDER BY timestamp) AS since_last
      FROM ${t.table} WHERE ${t.where} AND packet_type = 'join_request'
    ) heard
    WHERE since_last IS NULL OR since_last > INTERVAL '2 seconds'
  ) j`;
}

export async function getJoinRequests(scope: Scope, limit: number): Promise<Array<Record<string, unknown>>> {
  return query(`
    SELECT timestamp, gateway_id, join_eui, dev_eui, operator, rssi, snr
    FROM ${joinRequests(scope)}
    ORDER BY timestamp DESC
    LIMIT ${limit}
  `);
}

export async function getJoinEuis(scope: Scope): Promise<Array<Record<string, unknown>>> {
  return query(`
    SELECT join_eui, MIN(operator) AS operator, COUNT(*) AS total_attempts, COUNT(DISTINCT dev_eui) AS unique_dev_euis,
      MIN(timestamp) AS first_seen, MAX(timestamp) AS last_seen
    FROM ${joinRequests(scope)}
    GROUP BY join_eui
    ORDER BY total_attempts DESC
  `);
}

// One line per reception: they say which gateways hear the devices of this JoinEUI
export async function getJoinEuiTimeline({ hours }: Scope, joinEui: string): Promise<Array<Record<string, unknown>>> {
  return query(`
    SELECT timestamp, gateway_id, dev_eui, rssi, snr
    FROM packets
    WHERE packet_type = 'join_request' AND join_eui = ${quote(joinEui)} AND ${since(hours)}
    ORDER BY timestamp DESC
    LIMIT 500
  `);
}

// ---- Sessions ----

// Where each session of the last hours was, for the tracker to go on after a restart
export async function getLastSessions(hours: number): Promise<Session[]> {
  return query<Session>(`
    SELECT DISTINCT ON (session_id) session_id, dev_addr, dev_eui, f_cnt, EXTRACT(EPOCH FROM timestamp) * 1000 AS timestamp
    FROM packets
    WHERE ${since(hours)} AND packet_type = 'data' AND session_id IS NOT NULL AND f_cnt IS NOT NULL
    ORDER BY session_id, timestamp DESC
  `);
}
