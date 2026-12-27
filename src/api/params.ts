import type { FastifyRequest } from 'fastify';
import type { Scope } from '../types.js';
import type { DeviceQuery } from '../db/devices.js';
import { parsePrefix } from '../operators/prefixes.js';

// What a request asks, read here only: a value that is missing or makes no sense gives way to
// the default, one out of range to the nearest limit

export type Query = Record<string, unknown>;

export const queryOf = (request: FastifyRequest): Query => request.query as Query;

export function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

// 'a,b'. An empty text is an empty list, which matches nothing; null: nothing was asked.
export function list(value: unknown): string[] | null {
  return typeof value === 'string' ? value.split(',').map(item => item.trim()).filter(Boolean) : null;
}

export function integer(value: unknown, fallback: number, min: number, max: number): number;
export function integer(value: unknown, fallback: null, min: number, max: number): number | null;
export function integer(value: unknown, fallback: number | null, min: number, max: number): number | null {
  const number = parseInt(String(value), 10);
  return Number.isNaN(number) ? fallback : Math.min(Math.max(number, min), max);
}

const MAX_HOURS = 24 * 366;
const MAX_LIMIT = 10_000;

export const limitOf = (query: Query, fallback: number): number => integer(query.limit, fallback, 1, MAX_LIMIT);

export function scopeOf(query: Query, defaultHours = 24): Scope {
  const mode = text(query.filter_mode);
  const chirpstack = query.source === 'chirpstack' || mode === 'chirpstack';
  const prefixes = list(query.prefixes);
  const gatewayId = text(query.gateway_id);
  return {
    hours: integer(query.hours, defaultHours, 1, MAX_HOURS),
    gatewayId: gatewayId === 'all' ? null : gatewayId,
    groupName: text(query.group_name),
    filter: !chirpstack && (mode === 'owned' || mode === 'foreign') && prefixes
      ? { mode, prefixes: prefixes.flatMap(prefix => parsePrefix(prefix) ?? []) } : null,
    chirpstack,
  };
}

// On the packets one by one: the live feed, and the last ones of the database
export interface PacketFilters {
  packetTypes: string[] | null;
  gatewayIds: string[] | null;
  rssiMin: number | null;
  rssiMax: number | null;
  search: string | null;
}

export function packetFiltersOf(query: Query): PacketFilters {
  return {
    packetTypes: list(query.packet_types ?? query.types),
    gatewayIds: list(query.gateway_ids),
    ...rssiOf(query),
    search: text(query.search),
  };
}

export function rssiOf(query: Query): { rssiMin: number | null; rssiMax: number | null } {
  return { rssiMin: integer(query.rssi_min, null, -200, 100), rssiMax: integer(query.rssi_max, null, -200, 100) };
}

// The device of the path: a DevAddr, or a DevEUI among the ChirpStack devices
export function deviceOf(request: FastifyRequest, chirpstack: boolean): DeviceQuery {
  const { hours, gatewayId } = scopeOf(queryOf(request));
  return { id: (request.params as { id: string }).id.toUpperCase(), chirpstack, hours, gatewayId };
}
