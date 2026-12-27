import { query } from './index.js';
import { chirpstackAddresses, gatewayCondition, isHourly, since, traffic, type Traffic } from './sql.js';
import type { DownlinkStats, OperatorStats, Scope, SpectrumStats, TimeSeriesPoint } from '../types.js';

// The figures of the dashboard

export async function getSummary(scope: Scope): Promise<{ total_packets: number; unique_devices: number; total_airtime_ms: number }> {
  const t = traffic(scope);
  const [summary] = await query<{ total_packets: number; unique_devices: number; total_airtime_ms: number }>(`
    SELECT COALESCE(SUM(packets), 0) AS total_packets,
      COUNT(device) FILTER (WHERE is_data) AS unique_devices,
      COALESCE(SUM(airtime_us), 0) / 1000.0 AS total_airtime_ms
    FROM (
      SELECT ${t.device} AS device, ${t.isData} AS is_data, ${t.packets} AS packets, ${t.airtime} AS airtime_us
      FROM ${t.table} WHERE ${t.where}
      GROUP BY 1, 2
    ) d
  `);
  return summary;
}

export async function getOperators(scope: Scope): Promise<OperatorStats[]> {
  const t = traffic(scope);
  return query<OperatorStats>(`
    SELECT operator, SUM(packets) AS packet_count, COUNT(device) AS unique_devices, SUM(airtime_us) / 1000.0 AS total_airtime_ms
    FROM (
      SELECT operator, ${t.device} AS device, ${t.packets} AS packets, ${t.airtime} AS airtime_us
      FROM ${t.table} WHERE ${t.where} AND ${t.isData}
      GROUP BY 1, 2
    ) d
    GROUP BY operator
    ORDER BY packet_count DESC
  `);
}

const INTERVALS: Record<string, string> = { '5m': '5 minutes', '15m': '15 minutes', '1h': '1 hour', '1d': '1 day' };

export interface TimeSeriesOptions {
  from?: Date;          // the hours of the scope when it is not given
  to?: Date;
  interval: string;
  metric: string;       // 'packets' or 'airtime' (in seconds)
  groupBy?: string;     // 'gateway' or 'operator' (uplinks only)
}

export async function getTimeSeries(scope: Scope, { from, to, interval, metric, groupBy }: TimeSeriesOptions): Promise<TimeSeriesPoint[]> {
  const bucket = INTERVALS[interval] ?? INTERVALS['1h'];
  const hourly = bucket === INTERVALS['1h'] || bucket === INTERVALS['1d'];
  const column = hourly ? 'hour' : 'timestamp';
  const at = (date: Date) => `'${date.toISOString()}'::timestamptz`;
  const start = from ?? new Date(Date.now() - scope.hours * 3600_000);
  const t = traffic(scope, hourly,
    `${column} >= ${hourly ? `time_bucket('1 hour', ${at(start)})` : at(start)}${to ? ` AND ${column} <= ${at(to)}` : ''}`);

  // ChirpStack's events: by application, whatever is asked
  const group = scope.chirpstack || groupBy === 'operator' ? 'operator' : groupBy === 'gateway' ? 'gateway_id' : null;
  return query<TimeSeriesPoint>(`
    SELECT time_bucket('${bucket}', ${column}) AS timestamp,
      ${group ? `${group} AS "group",` : ''}
      ${metric === 'airtime' ? `${t.airtime} / 1000000.0` : t.packets} AS value
    FROM ${t.table}
    WHERE ${t.where} ${group === 'operator' ? `AND ${t.isData}` : ''}
    GROUP BY 1 ${group ? ', 2' : ''}
    ORDER BY 1 ${group ? ', 2' : ''}
  `);
}

export interface Usage {
  packet_count: number;
  airtime_us: number;
  usage_percent: number;    // of the airtime
}

// By channel or by spreading factor. The aggregates per device do not hold them: a filter on
// the devices goes through the packets.
async function getUsage<T extends Usage>(scope: Scope, column: 'frequency' | 'spreading_factor'): Promise<T[]> {
  let t: Pick<Traffic, 'table' | 'where' | 'packets' | 'airtime'> = traffic(scope, false);
  if (isHourly(scope.hours) && !scope.chirpstack && !scope.filter) {
    t = {
      table: 'packets_channel_sf_hourly',
      where: `${since(scope.hours, true)} AND ${gatewayCondition(scope) ?? 'TRUE'}`,
      packets: 'SUM(packet_count)',
      airtime: 'SUM(airtime_us_sum)',
    };
  }
  return query<T>(`
    SELECT ${column}, packet_count, airtime_us,
      COALESCE(airtime_us * 100.0 / NULLIF(SUM(airtime_us) OVER (), 0), 0) AS usage_percent
    FROM (
      SELECT ${column}, ${t.packets} AS packet_count, ${t.airtime} AS airtime_us
      FROM ${t.table} WHERE ${t.where} AND ${column} > 0
      GROUP BY 1
    ) d
    ORDER BY 1
  `);
}

export const getChannels = (scope: Scope) => getUsage<Usage & { frequency: number }>(scope, 'frequency');
export const getSpreadingFactors = (scope: Scope) => getUsage<Usage & { spreading_factor: number }>(scope, 'spreading_factor');

// The share of the time taken by what the gateways receive and by what they send, on average
// per gateway. ChirpStack devices: all their uplinks, and the downlinks sent to them.
export async function getSpectrum(scope: Scope): Promise<SpectrumStats> {
  const t = traffic(scope);
  const down = traffic({ ...scope, chirpstack: false });
  const from = scope.chirpstack
    ? `(SELECT ${t.airtime} FROM ${t.table} WHERE ${t.where}) AS rx,
       (SELECT ${down.airtime} FROM ${down.table}
        WHERE ${down.where} AND packet_type = 'downlink' AND dev_addr IN ${chirpstackAddresses(scope.hours)}) AS tx`
    : `${t.airtime} FILTER (WHERE packet_type IN ('data', 'join_request')) AS rx,
       ${t.airtime} FILTER (WHERE packet_type = 'downlink') AS tx
       FROM ${t.table} WHERE ${t.where} GROUP BY gateway_id`;
  const start = `NOW() - make_interval(hours => ${scope.hours})`;
  const windowUs = `(EXTRACT(EPOCH FROM NOW() - ${isHourly(scope.hours) ? `time_bucket('1 hour', ${start})` : `(${start})`}) * 1000000)`;
  const [stats] = await query<SpectrumStats>(`
    SELECT COALESCE(SUM(rx), 0) AS rx_airtime_us, COALESCE(SUM(tx), 0) AS tx_airtime_us,
      COALESCE(AVG(COALESCE(rx, 0)) / ${windowUs} * 100, 0) AS rx_airtime_percent,
      COALESCE(AVG(COALESCE(tx, 0)) / ${windowUs} * 100, 0) AS tx_duty_cycle_percent
    FROM (SELECT ${from}) g
  `);
  return stats;
}

// The downlinks, and what the gateways answered to them (the status is in operator)
export async function getDownlinks(scope: Scope): Promise<DownlinkStats> {
  const counts = `
    COALESCE(SUM(n) FILTER (WHERE packet_type = 'downlink'), 0) AS downlinks,
    COALESCE(SUM(n) FILTER (WHERE operator = 'ACK' AND packet_type = 'tx_ack'), 0) AS tx_ack_ok,
    COALESCE(SUM(n) FILTER (WHERE operator NOT IN ('ACK', 'IGNORED') AND packet_type = 'tx_ack'), 0) AS tx_ack_failed,
    COALESCE(SUM(n) FILTER (WHERE operator = 'DUTY_CYCLE_OVERFLOW' AND packet_type = 'tx_ack'), 0) AS tx_ack_duty_cycle`;
  let rows: string;
  if (scope.chirpstack) {
    // An answer does not say to which device: it is found by the id of the downlink (f_cnt)
    const t = traffic({ ...scope, chirpstack: false, filter: null }, false);
    rows = `WITH sent AS (
        SELECT packet_type, operator, f_cnt FROM packets
        WHERE ${t.where} AND packet_type = 'downlink' AND dev_addr IN ${chirpstackAddresses(scope.hours)}
      )
      SELECT ${counts} FROM (
        SELECT packet_type, operator, 1 AS n FROM sent
        UNION ALL
        SELECT packet_type, operator, 1 FROM packets
        WHERE ${t.where} AND packet_type = 'tx_ack' AND f_cnt IN (SELECT f_cnt FROM sent)
      ) d`;
  } else {
    const t = traffic({ ...scope, filter: null });
    rows = `SELECT ${counts} FROM (
        SELECT packet_type, operator, ${t.packets} AS n FROM ${t.table}
        WHERE ${t.where} AND packet_type IN ('downlink', 'tx_ack')
        GROUP BY 1, 2
      ) d`;
  }
  return (await query<DownlinkStats>(rows))[0];
}
