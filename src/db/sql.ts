import type { DeviceFilter, Scope } from '../types.js';

// The pieces the queries share. They are put together as text: every string goes through
// quote(), every number was checked when the request was read (api/params.ts).

export const quote = (value: string): string => `'${value.replaceAll("'", "''")}'`;

// After IN; nothing is in an empty list
export const quoteList = (values: string[]): string => `(${values.map(quote).join(', ') || 'NULL'})`;

// A day or more is read from the hourly aggregates (about 30 times fewer rows than the
// packets), a shorter window from the packets themselves, to the second
export const isHourly = (hours: number): boolean => hours >= 24;

// The last hours. In the aggregates it starts on the hour: up to one hour longer.
export function since(hours: number, hourly = false): string {
  return hourly
    ? `hour >= time_bucket('1 hour', NOW() - make_interval(hours => ${hours}))`
    : `timestamp > NOW() - make_interval(hours => ${hours})`;
}

// The gateway or the group asked for, null for all of them
export function gatewayCondition({ gatewayId, groupName }: Pick<Scope, 'gatewayId' | 'groupName'>): string | null {
  if (gatewayId) return `gateway_id = ${quote(gatewayId)}`;
  if (!groupName) return null;
  return `gateway_id IN (SELECT gateway_id FROM gateways WHERE ${
    groupName === '__none__' ? "COALESCE(group_name, '') = ''" : `group_name = ${quote(groupName)}`})`;
}

// The devices asked for. A DevAddr prefix is a range of addresses, and a DevAddr is stored as
// 8 uppercase hex digits: in byte order the text compares like the number.
export function devAddrCondition(filter: DeviceFilter, column = 'dev_addr'): string {
  const hex = (n: number) => quote((n >>> 0).toString(16).toUpperCase().padStart(8, '0'));
  const ranges = filter.prefixes.map(({ prefix, mask }) =>
    `${column} COLLATE "C" BETWEEN ${hex(prefix)} AND ${hex(prefix | ~mask)}`);
  return `${filter.mode === 'foreign' ? 'NOT ' : ''}(${ranges.join(' OR ') || 'FALSE'})`;
}

// The same among packets of every type: only data and downlinks have a DevAddr, the others pass
export function packetFilterCondition(filter: DeviceFilter): string {
  return `(packet_type NOT IN ('data', 'downlink') OR dev_addr IS NULL OR ${devAddrCondition(filter)})`;
}

// Where the figures of a scope are read, and how: the columns that differ between the packets
// of the gateways and ChirpStack's events, and between the rows and their hourly aggregates
export interface Traffic {
  table: string;
  where: string;
  packets: string;    // the number of packets in a group of rows
  airtime: string;    // their airtime in µs
  device: string;     // the column that names the device
  isData: string;     // is it an uplink
}

export function traffic(scope: Scope, hourly = isHourly(scope.hours), time = since(scope.hours, hourly)): Traffic {
  const suffix = hourly ? '_device_hourly' : '';
  const conditions = [time];
  const gateways = gatewayCondition(scope);
  if (scope.chirpstack) {
    // The events do not say which gateways: the devices whose address they heard
    if (gateways) conditions.push(`dev_addr IN (SELECT dev_addr FROM packets${suffix} WHERE ${gateways} AND ${time})`);
  } else {
    if (gateways) conditions.push(gateways);
    if (scope.filter) conditions.push(packetFilterCondition(scope.filter));
  }
  return {
    table: `${scope.chirpstack ? 'cs_' : ''}packets${suffix}`,
    where: conditions.join(' AND '),
    packets: hourly ? 'SUM(packet_count)' : 'COUNT(*)',
    airtime: hourly ? 'SUM(airtime_us_sum)' : 'SUM(airtime_us)',
    device: scope.chirpstack ? 'dev_eui' : 'dev_addr',
    isData: scope.chirpstack ? 'TRUE' : "packet_type = 'data'",
  };
}

// The addresses ChirpStack gave to its devices
export function chirpstackAddresses(hours: number): string {
  return `(SELECT dev_addr FROM cs_devices WHERE last_seen > NOW() - make_interval(hours => ${hours}) AND dev_addr IS NOT NULL)`;
}
