import { getDb, query } from './index.js';
import { chirpstackAddresses, isHourly, quote, since, traffic } from './sql.js';
import type { GatewayInfo, GatewayStats } from '../types.js';

// What is known of the gateways. Kept in memory too: only written when something changed, or
// once a minute to move last_seen, and read at each packet by the live feed.
const TOUCH_INTERVAL_MS = 60_000;
// Heard less than that: not worth a tab
const MIN_PACKETS = 10;

interface GatewayMeta {
  name: string | null;
  alias: string | null;
  group_name: string | null;
  latitude: number | null;
  longitude: number | null;
}

const known = new Map<string, GatewayMeta & { written: number }>();

export function getGatewayMeta(gatewayId: string): GatewayMeta | undefined {
  return known.get(gatewayId);
}

// The gateways whose id or name contains this text
export function findGateways(text: string): string[] {
  const needle = text.toLowerCase();
  return [...known].filter(([id, { name }]) => `${id} ${name ?? ''}`.toLowerCase().includes(needle)).map(([id]) => id);
}

export async function loadGateways(): Promise<void> {
  const rows = await query<GatewayMeta & { gateway_id: string }>(
    'SELECT gateway_id, name, alias, group_name, latitude, longitude FROM gateways');
  for (const { gateway_id, ...meta } of rows) known.set(gateway_id, { ...meta, written: 0 });
}

// What is null keeps the value already there. seen: false for what does not come from the air.
export async function updateGateway(
  gatewayId: string, info: GatewayInfo & { alias?: string | null; group_name?: string | null } = {}, seen = true
): Promise<void> {
  const now = Date.now();
  const cached = known.get(gatewayId);
  const news = {
    name: info.name ?? null,
    alias: info.alias ?? null,
    group_name: info.group_name ?? null,
    latitude: info.latitude ?? null,
    longitude: info.longitude ?? null,
  };
  if (cached) {
    const changed = (Object.keys(news) as Array<keyof GatewayMeta>).some(k => news[k] !== null && news[k] !== cached[k]);
    if (!changed && (!seen || now - cached.written < TOUCH_INTERVAL_MS)) return;
    // Taken now, so the packets that arrive while this write runs do not write too
    cached.written = now;
  }

  const sql = getDb();
  const [row] = await sql<GatewayMeta[]>`
    INSERT INTO gateways ${sql({ gateway_id: gatewayId, ...news, first_seen: new Date(now), last_seen: new Date(now) })}
    ON CONFLICT (gateway_id) DO UPDATE SET
      name       = COALESCE(EXCLUDED.name, gateways.name),
      alias      = COALESCE(EXCLUDED.alias, gateways.alias),
      group_name = COALESCE(EXCLUDED.group_name, gateways.group_name),
      latitude   = COALESCE(EXCLUDED.latitude, gateways.latitude),
      longitude  = COALESCE(EXCLUDED.longitude, gateways.longitude),
      last_seen  = ${seen ? sql`EXCLUDED.last_seen` : sql`gateways.last_seen`}
    RETURNING name, alias, group_name, latitude, longitude
  `;
  known.set(gatewayId, { ...row, written: now });
}

// The gateways and their traffic: one of them (only), or those that heard something and this one
// in any case (also)
export async function getGateways(hours: number, { only = null, also = null }: { only?: string | null; also?: string | null } = {}): Promise<GatewayStats[]> {
  const t = traffic({ hours, gatewayId: only, groupName: null, filter: null, chirpstack: false });
  return query<GatewayStats>(`
    SELECT g.gateway_id, g.name, g.alias, g.group_name, g.first_seen, g.last_seen, g.latitude, g.longitude,
      COALESCE(s.packet_count, 0) AS packet_count,
      COALESCE(s.unique_devices, 0) AS unique_devices,
      COALESCE(s.airtime_us, 0) / 1000.0 AS total_airtime_ms
    FROM gateways g
    LEFT JOIN (
      SELECT gateway_id, SUM(packets) AS packet_count, SUM(airtime_us) AS airtime_us,
        COUNT(dev_addr) FILTER (WHERE is_data) AS unique_devices
      FROM (
        SELECT gateway_id, dev_addr, ${t.isData} AS is_data, ${t.packets} AS packets, ${t.airtime} AS airtime_us
        FROM ${t.table} WHERE ${t.where}
        GROUP BY 1, 2, 3
      ) d
      GROUP BY gateway_id
    ) s ON s.gateway_id = g.gateway_id
    WHERE ${only ? `g.gateway_id = ${quote(only)}` : `s.packet_count >= ${MIN_PACKETS}${also ? ` OR g.gateway_id = ${quote(also)}` : ''}`}
    ORDER BY packet_count DESC
  `);
}

// The gateways that heard ChirpStack devices, and how many of their packets
export async function getChirpStackGateways(hours: number): Promise<Array<{ gateway_id: string; packet_count: number }>> {
  const hourly = isHourly(hours);
  return query(`
    SELECT gateway_id, ${hourly ? 'SUM(packet_count)' : 'COUNT(*)'} AS packet_count
    FROM packets${hourly ? '_device_hourly' : ''}
    WHERE ${since(hours, hourly)} AND dev_addr IN ${chirpstackAddresses(hours)}
    GROUP BY gateway_id
  `);
}
