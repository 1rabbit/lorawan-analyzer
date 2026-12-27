import { query } from './index.js';
import { devAddrCondition, gatewayCondition, isHourly, quote, since, traffic } from './sql.js';
import type { ChirpStackDevice, DeviceStats, LossStats, Scope } from '../types.js';

// The devices: their list, then one of them. By DevAddr from the packets of the gateways, by
// DevEUI from ChirpStack's events.

// ---- The frames missed ----

// The holes in the counter of each session: a session of the tracker, or the DevAddr in
// ChirpStack's events (it changes at each join). Per clock hour: the frames received and the
// range of their counter; what is missing lies between the last frame of the previous hour
// and the last one of this hour. An hour where the counter went back (a reset) counts nothing:
// it starts below the previous one, or spans more than a frame a second.
//
// Gives key, frames and missed, per device or per gateway.
function lossSql(scope: Scope, key: 'device' | 'gateway_id' = 'device', condition = 'TRUE'): string {
  return `
    SELECT key, SUM(frames) AS frames, SUM(GREATEST(CASE
        WHEN fcnt_max - fcnt_min > 3600 THEN 0
        WHEN prev_max IS NULL THEN fcnt_max - fcnt_min + 1 - frames
        WHEN fcnt_min > prev_max THEN fcnt_max - prev_max - frames
        ELSE 0 END, 0)) AS missed
    FROM (
      SELECT *, LAG(fcnt_max) OVER (PARTITION BY (key COLLATE "C"), (sid COLLATE "C") ORDER BY hour) AS prev_max
      FROM (${frameHours(scope, key, condition)}) h
      WHERE fcnt_min IS NOT NULL
    ) h
    GROUP BY key`;
}

function frameHours(scope: Scope, key: 'device' | 'gateway_id', condition: string): string {
  const t = traffic(scope);
  const column = key === 'device' ? t.device : key;
  const byGateway = scope.gatewayId !== null || key === 'gateway_id';

  if (isHourly(scope.hours) && (scope.chirpstack || byGateway)) {
    return `SELECT ${column} AS key, ${scope.chirpstack ? "COALESCE(dev_addr, '') AS sid" : 'sid'}, hour, fcnt_min, fcnt_max, frames
      FROM ${t.table} WHERE ${t.where} AND ${t.isData} AND ${condition}`;
  }
  // All the gateways: this aggregate counts once a frame that several of them heard
  if (isHourly(scope.hours) && !scope.groupName) {
    return `SELECT dev_addr AS key, sid, hour, fcnt_min, fcnt_max, frames
      FROM packets_frames_hourly
      WHERE ${since(scope.hours, true)} AND ${scope.filter ? devAddrCondition(scope.filter) : 'TRUE'} AND ${condition}`;
  }
  // A short window, or a group of gateways: from the packets
  const raw = traffic(scope, false);
  return `SELECT key, sid, hour, MIN(f_cnt) AS fcnt_min, MAX(f_cnt) AS fcnt_max, COUNT(*) AS frames
    FROM (
      SELECT DISTINCT ${column} AS key, COALESCE(${scope.chirpstack ? 'dev_addr' : 'session_id'}, '') AS sid,
        time_bucket('1 hour', timestamp) AS hour, f_cnt
      FROM ${raw.table} WHERE ${raw.where} AND ${raw.isData} AND f_cnt IS NOT NULL AND ${condition}
    ) f
    GROUP BY 1, 2, 3`;
}

// ---- The list ----

export interface DeviceListOptions {
  limit: number;
  operator?: string;
  rssiMin?: number | null;    // of the average
  rssiMax?: number | null;
}

export async function getDevices(scope: Scope, { limit, operator, rssiMin = null, rssiMax = null }: DeviceListOptions): Promise<DeviceStats[]> {
  const t = traffic(scope);
  const hourly = isHourly(scope.hours);
  const average = (column: string) => `${hourly ? `SUM(${column}_sum) / SUM(packet_count)` : `AVG(${column})`}::float8`;
  // Not in the aggregate of ChirpStack's events
  const range = (name: string, column = name) => scope.chirpstack
    ? `NULL::int AS min_${name}, NULL::int AS max_${name}`
    : `MIN(${hourly ? `${name}_min` : column}) AS min_${name}, MAX(${hourly ? `${name}_max` : column}) AS max_${name}`;
  const seen = scope.chirpstack
    ? 'NULL::timestamptz AS first_seen, NULL::timestamptz AS last_seen'
    : hourly ? 'MIN(first_seen) AS first_seen, MAX(last_seen) AS last_seen'
      : 'MIN(timestamp) AS first_seen, MAX(timestamp) AS last_seen';
  const having = [
    ...(rssiMin === null ? [] : [`${average('rssi')} >= ${rssiMin}`]),
    ...(rssiMax === null ? [] : [`${average('rssi')} <= ${rssiMax}`]),
  ];

  return query<DeviceStats>(`
    WITH stats AS (
      SELECT ${t.device} AS key, MIN(operator) AS operator, ${t.packets} AS packet_count, ${seen},
        ${average('rssi')} AS avg_rssi, ${range('rssi')},
        ${average('snr')} AS avg_snr, ${range('snr')},
        ${range('sf', 'spreading_factor')}
      FROM ${t.table} WHERE ${t.where} AND ${t.isData} ${operator ? `AND operator = ${quote(operator)}` : ''}
      GROUP BY 1
      ${having.length > 0 ? `HAVING ${having.join(' AND ')}` : ''}
      ORDER BY packet_count DESC
      LIMIT ${limit}
    ),
    loss AS (${lossSql(scope)})
    SELECT
      ${scope.chirpstack
        ? `COALESCE(d.dev_addr, d.dev_eui) AS dev_addr, d.dev_eui, d.device_name, d.application_id, d.application_name,
           COALESCE(d.application_name, d.application_id) AS operator, d.last_seen`
        : 's.key AS dev_addr, s.operator, s.last_seen'},
      s.packet_count, s.avg_rssi, s.min_rssi, s.max_rssi, s.avg_snr, s.min_snr, s.max_snr, s.min_sf, s.max_sf,
      COALESCE(EXTRACT(EPOCH FROM s.last_seen - s.first_seen) / NULLIF(l.frames + l.missed - 1, 0), 0) AS avg_interval_s,
      COALESCE(l.missed, 0) AS missed_packets,
      COALESCE(l.missed * 100.0 / (l.frames + l.missed), 0) AS loss_percent
    FROM stats s
    LEFT JOIN loss l ON l.key = s.key
    ${scope.chirpstack ? 'JOIN cs_devices d ON d.dev_eui = s.key ORDER BY d.last_seen DESC' : 'ORDER BY s.packet_count DESC'}
  `);
}

// ---- ChirpStack's devices, as their last uplink described them ----

export async function getChirpStackDevices(): Promise<ChirpStackDevice[]> {
  return query('SELECT dev_eui, dev_addr, device_name, application_id, application_name FROM cs_devices');
}

export async function getChirpStackDevice(devEui: string): Promise<(ChirpStackDevice & { last_seen: Date; packet_count: number }) | null> {
  const [device] = await query<ChirpStackDevice & { last_seen: Date; packet_count: number }>(`
    SELECT dev_eui, dev_addr, device_name, application_id, application_name, last_seen, packet_count
    FROM cs_devices WHERE dev_eui = ${quote(devEui)}
  `);
  return device ?? null;
}

export async function hasChirpStackDevices(): Promise<boolean> {
  const [{ found }] = await query<{ found: boolean }>('SELECT EXISTS (SELECT 1 FROM cs_devices) AS found');
  return found;
}

// ---- One device ----

export interface DeviceQuery {
  id: string;                 // its DevAddr, or its DevEUI in ChirpStack's events
  chirpstack: boolean;
  hours: number;
  gatewayId: string | null;   // as heard by this gateway (the events do not say it)
}

const is = ({ chirpstack, id }: DeviceQuery): string => `${chirpstack ? 'dev_eui' : 'dev_addr'} = ${quote(id)}`;

// Its uplinks, as text after FROM
function uplinks(device: DeviceQuery): string {
  const conditions = [is(device), since(device.hours)];
  if (device.chirpstack) return `cs_packets WHERE ${conditions.join(' AND ')}`;
  if (device.gatewayId) conditions.push(gatewayCondition({ gatewayId: device.gatewayId, groupName: null })!);
  return `packets WHERE ${conditions.join(' AND ')} AND packet_type = 'data'`;
}

// Its frames, each once: what the counter moved by (step) and the time since the previous
// frame of the same session. ChirpStack gives one event per frame, whatever heard it.
function steps(device: DeviceQuery): string {
  return `
    SELECT timestamp, f_cnt, f_cnt - LAG(f_cnt) OVER w AS step,
      EXTRACT(EPOCH FROM timestamp - LAG(timestamp) OVER w) AS seconds
    FROM (${device.chirpstack
      ? `SELECT dev_addr AS sid, f_cnt, timestamp FROM ${uplinks(device)} AND f_cnt IS NOT NULL`
      : `SELECT session_id AS sid, f_cnt, MIN(timestamp) AS timestamp FROM ${uplinks(device)} AND f_cnt IS NOT NULL GROUP BY 1, 2`}
    ) frames
    WINDOW w AS (PARTITION BY sid ORDER BY timestamp)`;
}

export async function getDeviceProfile(device: DeviceQuery): Promise<Record<string, unknown> | null> {
  // The airtime of the device: each transmission once, unless one gateway was asked for
  const once = device.chirpstack || device.gatewayId ? 'TRUE' : 'is_copy IS NOT TRUE';
  const [profile] = await query<Record<string, unknown>>(`
    SELECT p.*${device.chirpstack ? ', d.device_name, d.application_id, d.application_name' : ''}
    FROM (
      SELECT ${device.chirpstack ? 'dev_eui' : 'dev_addr'}, MIN(operator) AS operator,
        MIN(timestamp) AS first_seen, MAX(timestamp) AS last_seen, COUNT(*) AS packet_count,
        COALESCE(SUM(airtime_us) FILTER (WHERE ${once}), 0) / 1000.0 AS total_airtime_ms,
        AVG(rssi)::float8 AS avg_rssi, AVG(snr)::float8 AS avg_snr
      FROM ${uplinks(device)}
      GROUP BY 1
    ) p
    ${device.chirpstack ? 'JOIN cs_devices d ON d.dev_eui = p.dev_eui' : ''}
  `);
  return profile ?? null;
}

// The last packets, in both directions
export async function getDeviceActivity(device: DeviceQuery): Promise<Array<Record<string, unknown>>> {
  const columns = 'timestamp, f_cnt, f_port, rssi, snr, spreading_factor, frequency, payload_size, airtime_us';
  const gateway = gatewayCondition({ gatewayId: device.gatewayId, groupName: null }) ?? 'TRUE';
  return query(`
    SELECT ${device.chirpstack
      ? `${columns} FROM ${uplinks(device)}`
      : `gateway_id, packet_type, ${columns} FROM packets WHERE ${is(device)} AND ${since(device.hours)} AND ${gateway}`}
    ORDER BY timestamp DESC
    LIMIT 1000
  `);
}

export async function getDeviceTimeline(device: DeviceQuery): Promise<Array<{ timestamp: Date; f_cnt: number; gap: boolean; missed: number }>> {
  return query(`
    SELECT timestamp, f_cnt, COALESCE(step > 1, FALSE) AS gap, GREATEST(COALESCE(step, 1) - 1, 0) AS missed
    FROM (${steps(device)}) s
    ORDER BY timestamp
  `);
}

// How long between two frames received, by minute; and on average between two frames sent
export async function getDeviceIntervals(device: DeviceQuery): Promise<{ intervals: Array<{ interval_seconds: number; count: number }>; average_s: number }> {
  const rows = await query<{ interval_seconds: number; count: number; seconds: number; steps: number }>(`
    SELECT FLOOR(seconds / 60) * 60 AS interval_seconds, COUNT(*) AS count, SUM(seconds) AS seconds, SUM(step) AS steps
    FROM (${steps(device)}) s
    WHERE step > 0 AND seconds > 0
    GROUP BY 1
    ORDER BY 1
  `);
  const sum = (key: 'seconds' | 'steps') => rows.reduce((total, row) => total + row[key], 0);
  return {
    intervals: rows.filter(r => r.interval_seconds < 86400).map(({ interval_seconds, count }) => ({ interval_seconds, count })),
    average_s: rows.length > 0 ? sum('seconds') / sum('steps') : 0,
  };
}

// RSSI and SNR of its packets; over a long window, a part of them spread over all of it
const MAX_POINTS = 1000;

export async function getDeviceSignal(device: DeviceQuery): Promise<Array<{ timestamp: Date; avg_rssi: number; avg_snr: number; packet_count: number }>> {
  return query(`
    SELECT timestamp, rssi AS avg_rssi, snr AS avg_snr, 1 AS packet_count
    FROM (SELECT timestamp, rssi, snr, COUNT(*) OVER () AS total FROM ${uplinks(device)}) p
    WHERE ABS(HASHTEXT(timestamp::text)::bigint) % CEIL(total / ${MAX_POINTS}.0)::bigint = 0
    ORDER BY timestamp
  `);
}

interface Share {
  key: string;
  value: number;
  count: number;
}

export async function getDeviceDistributions(device: DeviceQuery): Promise<{ sf: Share[]; frequency: Share[] }> {
  const rows = await query<{ spreading_factor: number | null; frequency: number | null; count: number }>(`
    SELECT spreading_factor, frequency, COUNT(*) AS count
    FROM ${uplinks(device)}
    GROUP BY GROUPING SETS ((spreading_factor), (frequency))
    ORDER BY 1, 2
  `);
  const shares = (column: 'spreading_factor' | 'frequency') => rows.flatMap(row => {
    const value = row[column];
    return value === null ? [] : [{ key: String(value), value, count: row.count }];
  });
  return { sf: shares('spreading_factor'), frequency: shares('frequency') };
}

// All the gateways together, then as each of them heard the device
export async function getDeviceLoss(device: DeviceQuery): Promise<LossStats> {
  const { hours, gatewayId, chirpstack } = device;
  const scope: Scope = { hours, gatewayId, groupName: null, filter: null, chirpstack };
  type Loss = { key: string; frames: number; missed: number };
  const [[total], gateways] = await Promise.all([
    query<Loss>(lossSql(scope, 'device', is(device))),
    chirpstack ? [] : query<Loss>(`${lossSql(scope, 'gateway_id', is(device))} ORDER BY frames DESC`),
  ]);
  const { frames, missed } = total ?? { frames: 0, missed: 0 };
  const percent = (l: Pick<Loss, 'frames' | 'missed'>) => (l.missed > 0 ? l.missed * 100 / (l.frames + l.missed) : 0);
  return {
    total_received: frames,
    total_expected: frames + missed,
    total_missed: missed,
    loss_percent: percent({ frames, missed }),
    per_gateway: gateways.map(g => ({ gateway_id: g.key, received: g.frames, missed: g.missed, loss_percent: percent(g) })),
  };
}
