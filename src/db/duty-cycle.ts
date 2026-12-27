import { query } from './index.js';
import { devAddrCondition, gatewayCondition, since } from './sql.js';
import type { Scope } from '../types.js';
import type { DeviceQuery } from './devices.js';

// Duty cycle of the devices, per European sub-band: the airtime of a device over any
// sliding hour, against the limit of the sub-band.
//
// - From the gateways' packets, not from ChirpStack's events: they carry the real size of
//   the frame, its retransmissions, and the join requests.
// - A transmission heard by several gateways counts once (packets.is_copy, set on arrival).
//   A retransmission counts: it is airtime again.
// - What the gateways did not hear is not counted: the real figure can only be higher.

// ERC/REC 70-03 annex 1 / EN 300 220, the sub-bands LoRaWAN uses in EU868
const SUB_BANDS = [
  { name: '863–865 MHz', from: 863_000_000, to: 865_000_000, limit: 0.1 },
  { name: '865–868 MHz', from: 865_000_000, to: 868_000_000, limit: 1 },
  { name: '868–868.6 MHz', from: 868_000_000, to: 868_600_000, limit: 1 },
  { name: '868.7–869.2 MHz', from: 868_700_000, to: 869_200_000, limit: 0.1 },
  { name: '869.4–869.65 MHz', from: 869_400_000, to: 869_650_000, limit: 10 },
  { name: '869.7–870 MHz', from: 869_700_000, to: 870_000_000, limit: 1 },
];

const HOUR_US = 3_600_000_000;

const SUB_BANDS_SQL = `(VALUES ${SUB_BANDS.map(b =>
  `('${b.name}', ${b.from}::bigint, ${b.to}::bigint, ${b.limit}::float8)`).join(', ')}
) AS b(name, f_from, f_to, max_pct)`;

export interface DeviceBandDutyCycle {
  dev_addr: string | null;     // the last one used; null when only join requests were heard
  dev_eui: string | null;      // known for the ChirpStack devices and the join requests
  device_name: string | null;
  application_name: string | null;
  operator: string;
  band: string;
  limit_percent: number;
  peak_percent: number;        // the busiest sliding hour
  peak_at: Date;               // its end
  peak_frames: number;
  average_percent: number;     // over the whole window
  over_limit: boolean;
  last_over: Date | null;
  min_sf: number | null;
  max_sf: number | null;
}

// Which ChirpStack devices use an address: one, or several that share it
function ownersSql(hours: number, condition: string = 'dev_addr IS NOT NULL'): string {
  return `SELECT dev_addr, ARRAY_AGG(DISTINCT dev_eui) AS euis
      FROM cs_packets_device_hourly
      WHERE ${condition} AND ${since(hours + 1, true)}
      GROUP BY dev_addr`;
}

// The devices over the limit of a sub-band, the worst first. Null when the network does not
// use the European sub-bands: these limits are not its own.
export async function getDevicesOverDutyCycle(scope: Scope): Promise<DeviceBandDutyCycle[] | null> {
  const window = since(scope.hours + 1, true);

  // Data packets are known by their address, join requests by their DevEUI
  const isKnown = 'device IN (SELECT dev_eui FROM cs_devices)';
  const data: string[] = [];
  const joins: string[] = [];
  if (scope.chirpstack) {
    data.push('device IN (SELECT dev_addr FROM owners)');
    joins.push(isKnown);
  } else if (scope.filter) {
    data.push(devAddrCondition(scope.filter, 'device'));
    joins.push(scope.filter.mode === 'owned' ? isKnown : `NOT (${isKnown})`);
  }

  // Heard by the gateway or the group asked for; the airtime stays the one of all gateways
  const gateways = gatewayCondition(scope);
  if (gateways) {
    data.push(`device IN (SELECT dev_addr FROM packets_device_hourly WHERE packet_type = 'data' AND ${gateways} AND ${window})`);
    joins.push(`device IN (SELECT dev_eui FROM packets WHERE packet_type = 'join_request' AND ${gateways}
      AND ${since(scope.hours + 1)})`);
  }
  const all = (conditions: string[]) => conditions.map(c => `AND ${c}`).join(' ');

  // The devices that can be over: a sliding hour lies within two clock hours that follow
  // each other, so together they hold at least its airtime
  const [found] = await query<{ seen: number; addrs: string[]; joins: string[] }>(`
    WITH owners AS (
      ${ownersSql(scope.hours)}
    ),
    hours AS (
      SELECT CASE WHEN CARDINALITY(o.euis) = 1 THEN o.euis[1] ELSE a.device END AS owner,
             a.device, a.is_join, b.name AS band, b.max_pct, a.hour, a.airtime_us_sum AS airtime_us,
             CASE WHEN a.is_join THEN TRUE ${all(joins)} ELSE TRUE ${all(data)} END AS wanted
      FROM packets_airtime_hourly a
      JOIN ${SUB_BANDS_SQL} ON a.frequency >= b.f_from AND a.frequency < b.f_to
      LEFT JOIN owners o ON NOT a.is_join AND o.dev_addr = a.device
      WHERE a.device IS NOT NULL AND ${window}
    ),
    per_hour AS (
      SELECT owner, band, hour, MIN(max_pct) AS max_pct, SUM(airtime_us) AS airtime_us, BOOL_OR(wanted) AS wanted
      FROM hours GROUP BY owner, band, hour
    ),
    can_be_over AS (
      SELECT DISTINCT owner FROM (
        SELECT owner, wanted, max_pct,
          SUM(airtime_us) OVER (PARTITION BY owner, band ORDER BY hour
                                RANGE BETWEEN INTERVAL '1 hour' PRECEDING AND CURRENT ROW) AS two_hours_us
        FROM per_hour
      ) t
      WHERE wanted AND two_hours_us > max_pct / 100 * ${HOUR_US}
    )
    SELECT (SELECT COUNT(*) FROM hours)::int AS seen,
      ARRAY(SELECT DISTINCT device FROM hours WHERE NOT is_join AND owner IN (SELECT owner FROM can_be_over)) AS addrs,
      ARRAY(SELECT DISTINCT device FROM hours WHERE is_join AND owner IN (SELECT owner FROM can_be_over)) AS joins
  `);

  if (found.seen === 0) return null;
  if (found.addrs.length === 0 && found.joins.length === 0) return [];
  return perSubBand(found.addrs, found.joins, scope.hours, { onlyOver: true });
}

// Every sub-band used by one device. By DevAddr: several devices when ChirpStack knows that
// they share it. By DevEUI: through the addresses it had.
export async function getDeviceDutyCycle({ id, chirpstack, hours }: DeviceQuery): Promise<DeviceBandDutyCycle[]> {
  const rows = await query<{ dev_addr: string; dev_eui: string }>(`
    SELECT DISTINCT dev_addr, dev_eui FROM cs_packets_device_hourly
    WHERE ${chirpstack ? 'dev_eui' : 'dev_addr'} = $1::text AND dev_addr IS NOT NULL AND ${since(hours + 1, true)}
  `, [id]);
  if (!chirpstack) return perSubBand([id], rows.map(r => r.dev_eui), hours);
  const bands = await perSubBand(rows.map(r => r.dev_addr), [id], hours);
  return bands.filter(b => b.dev_eui === id);
}

// The sliding hour, for the devices behind these addresses and these joining DevEUIs
async function perSubBand(
  addrs: string[], joinEuis: string[], hours: number, { onlyOver = false } = {}
): Promise<DeviceBandDutyCycle[]> {
  return query<DeviceBandDutyCycle>(`
    WITH owners AS (
      ${ownersSql(hours, 'dev_addr = ANY($1::text[])')}
    ),
    heard AS (
      SELECT timestamp AS ts, dev_addr, NULL::text AS dev_eui, operator, frequency, spreading_factor AS sf, airtime_us, f_cnt
      FROM packets
      WHERE dev_addr = ANY($1::text[]) AND packet_type = 'data' AND is_copy IS NOT TRUE
        AND timestamp > NOW() - make_interval(hours => $3::int + 1)
      UNION ALL
      SELECT timestamp, NULL, dev_eui, operator, frequency, spreading_factor, airtime_us, NULL
      FROM packets
      WHERE dev_eui = ANY($2::text[]) AND packet_type = 'join_request' AND is_copy IS NOT TRUE
        AND timestamp > NOW() - make_interval(hours => $3::int + 1)
    ),
    -- Shared address: ChirpStack's event of the same frame says which device it was. It
    -- counts the frames on 32 bits, the air carries 16.
    shared AS (
      SELECT DISTINCT ON (h.dev_addr, h.ts, h.f_cnt, h.frequency) h.dev_addr, h.ts, h.f_cnt, h.frequency, c.dev_eui
      FROM cs_packets c
      JOIN heard h ON h.dev_addr = c.dev_addr AND c.f_cnt % 65536 = h.f_cnt % 65536
        AND c.timestamp BETWEEN h.ts - INTERVAL '1 minute' AND h.ts + INTERVAL '10 seconds'
      WHERE c.dev_eui = ANY(ARRAY(SELECT UNNEST(euis) FROM owners WHERE CARDINALITY(euis) > 1))
        AND c.timestamp > NOW() - make_interval(hours => $3::int + 2)
    ),
    sent AS (
      SELECT h.ts, h.dev_addr, h.operator, h.sf, h.airtime_us, b.name AS band, b.max_pct,
        COALESCE(h.dev_eui, CASE WHEN CARDINALITY(o.euis) = 1 THEN o.euis[1] ELSE s.dev_eui END) AS dev_eui
      FROM heard h
      JOIN ${SUB_BANDS_SQL} ON h.frequency >= b.f_from AND h.frequency < b.f_to
      LEFT JOIN owners o ON o.dev_addr = h.dev_addr
      LEFT JOIN shared s ON s.dev_addr = h.dev_addr AND s.ts = h.ts AND s.f_cnt = h.f_cnt AND s.frequency = h.frequency
    ),
    sliding AS (
      SELECT *, COALESCE(dev_eui, dev_addr) AS device, ts > NOW() - make_interval(hours => $3::int) AS inside,
        SUM(airtime_us) OVER w AS hour_us, COUNT(*) OVER w AS hour_frames
      FROM sent
      WINDOW w AS (PARTITION BY COALESCE(dev_eui, dev_addr), band ORDER BY ts
                   RANGE BETWEEN INTERVAL '1 hour' PRECEDING AND CURRENT ROW)
    )
    SELECT s.*, s.last_over IS NOT NULL AS over_limit, NULLIF(d.device_name, '') AS device_name, d.application_name
    FROM (
      SELECT MIN(dev_eui) AS dev_eui, band,
        (ARRAY_AGG(dev_addr ORDER BY ts DESC) FILTER (WHERE dev_addr IS NOT NULL))[1] AS dev_addr,
        (ARRAY_AGG(operator ORDER BY (dev_addr IS NULL), ts DESC))[1] AS operator,
        MIN(max_pct) AS limit_percent,
        MAX(hour_us) FILTER (WHERE inside)::float8 / ${HOUR_US} * 100 AS peak_percent,
        (ARRAY_AGG(ts ORDER BY hour_us DESC, ts DESC) FILTER (WHERE inside))[1] AS peak_at,
        (ARRAY_AGG(hour_frames ORDER BY hour_us DESC, ts DESC) FILTER (WHERE inside))[1] AS peak_frames,
        SUM(airtime_us) FILTER (WHERE inside)::float8 / (${HOUR_US}::float8 * $3::int) * 100 AS average_percent,
        MAX(ts) FILTER (WHERE inside AND hour_us > max_pct / 100 * ${HOUR_US}) AS last_over,
        MIN(sf) FILTER (WHERE inside) AS min_sf,
        MAX(sf) FILTER (WHERE inside) AS max_sf
      FROM sliding
      GROUP BY device, band
      HAVING COUNT(*) FILTER (WHERE inside) > 0
    ) s
    LEFT JOIN cs_devices d ON d.dev_eui = s.dev_eui
    ${onlyOver ? 'WHERE s.last_over IS NOT NULL' : ''}
    ORDER BY s.peak_percent / s.limit_percent DESC
  `, [addrs, joinEuis, hours]);
}
