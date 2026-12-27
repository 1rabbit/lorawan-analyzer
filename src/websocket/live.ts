import type { WebSocket } from '@fastify/websocket';
import type { ChirpStackDevice, ChirpStackEvent, LivePacket, PacketType, ParsedPacket, Scope } from '../types.js';
import type { PacketFilters } from '../api/params.js';
import { getGatewayMeta } from '../db/gateways.js';
import { matchesPrefix } from '../operators/prefixes.js';

// Sends each packet to the pages that asked for it, as it arrives

interface LiveClient {
  socket: WebSocket;
  scope: Scope;
  filters: PacketFilters;
  alive: boolean;
}

const clients = new Set<LiveClient>();

// Keeps the connection open through the proxies, and drops the pages gone without a word
const PING_INTERVAL_MS = 30_000;

setInterval(() => {
  for (const client of clients) {
    if (!client.alive) client.socket.terminate();
    client.alive = false;
    client.socket.ping();
  }
}, PING_INTERVAL_MS).unref();

export function addLiveClient(socket: WebSocket, scope: Scope, filters: PacketFilters): void {
  const client: LiveClient = { socket, scope, filters, alive: true };
  clients.add(client);
  socket.on('pong', () => { client.alive = true; });
  socket.on('close', () => clients.delete(client));
  socket.on('error', () => clients.delete(client));
}

// gatewayIds: the gateways that heard or sent the packet
function broadcast(packet: LivePacket, gatewayIds: string[]): void {
  let message: string | null = null;
  for (const client of clients) {
    if (client.socket.readyState !== 1 || !wants(client, packet, gatewayIds)) continue;
    client.socket.send(message ??= JSON.stringify(packet));
  }
}

function wants({ scope, filters }: LiveClient, packet: LivePacket, gatewayIds: string[]): boolean {
  if (scope.chirpstack !== (packet.source === 'chirpstack')) return false;
  if (filters.packetTypes && !filters.packetTypes.includes(packet.type)) return false;

  const { gatewayId, groupName, filter } = scope;
  if (filters.gatewayIds && !gatewayIds.some(id => filters.gatewayIds!.includes(id))) return false;
  if (gatewayId) {
    if (!gatewayIds.includes(gatewayId)) return false;
  } else if (groupName && !gatewayIds.some(id => (getGatewayMeta(id)?.group_name || '__none__') === groupName)) {
    return false;
  }

  // Only what was received has an RSSI
  if (packet.type === 'data' || packet.type === 'join_request') {
    if (filters.rssiMin !== null && packet.rssi < filters.rssiMin) return false;
    if (filters.rssiMax !== null && packet.rssi > filters.rssiMax) return false;
  }

  if (filter && packet.dev_addr) {
    const owned = filter.prefixes.some(prefix => matchesPrefix(packet.dev_addr!, prefix));
    if (owned !== (filter.mode === 'owned')) return false;
  }

  if (filters.search) {
    const texts = [packet.operator, packet.dev_addr, packet.dev_eui, packet.join_eui, packet.device_name,
      ...gatewayIds.flatMap(id => {
        const gateway = getGatewayMeta(id);
        return [id, gateway?.name, gateway?.alias, gateway?.group_name];
      })];
    if (!texts.filter(Boolean).join(' ').toLowerCase().includes(filters.search.toLowerCase())) return false;
  }
  return true;
}

function dataRate(spreadingFactor: number | null, bandwidth: number): string {
  return spreadingFactor ? `SF${spreadingFactor}BW${bandwidth / 1000}` : 'Unknown';
}

export function broadcastPacket(packet: ParsedPacket): void {
  if (clients.size === 0) return;
  const isAck = packet.packet_type === 'tx_ack';
  const live: LivePacket = {
    timestamp: packet.timestamp.getTime(),
    gateway_id: packet.gateway_id,
    gateway_name: getGatewayMeta(packet.gateway_id)?.name ?? undefined,
    border_gateway_id: packet.border_gateway_id ?? undefined,
    type: packet.packet_type,
    dev_addr: packet.dev_addr ?? undefined,
    dev_eui: packet.dev_eui ?? undefined,
    join_eui: packet.join_eui ?? undefined,
    operator: packet.operator,
    data_rate: dataRate(packet.spreading_factor, packet.bandwidth),
    frequency: packet.frequency / 1_000_000,
    snr: packet.snr,
    rssi: packet.rssi,
    payload_size: packet.payload_size,
    airtime_ms: packet.airtime_us / 1000,
    f_cnt: packet.f_cnt ?? undefined,
    f_port: isAck ? undefined : packet.f_port ?? undefined,
    confirmed: packet.confirmed ?? undefined,
    tx_status: isAck ? packet.operator : undefined,
  };
  broadcast(live, [packet.gateway_id]);

  // A downlink to a ChirpStack device: shown among them too
  const devEui = packet.packet_type === 'downlink' && packet.dev_addr && devEuiByAddr.get(packet.dev_addr);
  if (devEui) broadcast({ ...live, dev_eui: devEui, ...named(devEui) }, [packet.gateway_id]);
}

// ---- ChirpStack devices ----

const devices = new Map<string, ChirpStackDevice>();
const devEuiByAddr = new Map<string, string>();

export function rememberDevice(device: ChirpStackDevice): void {
  const previous = devices.get(device.dev_eui)?.dev_addr;
  if (previous && previous !== device.dev_addr && devEuiByAddr.get(previous) === device.dev_eui) devEuiByAddr.delete(previous);
  devices.set(device.dev_eui, device);
  if (device.dev_addr) devEuiByAddr.set(device.dev_addr, device.dev_eui);
}

function named(devEui: string): Pick<LivePacket, 'source' | 'device_name'> & { operator?: string } {
  const device = devices.get(devEui);
  return {
    source: 'chirpstack',
    device_name: device?.device_name || devEui,
    ...(device && { operator: device.application_name ?? device.application_id }),
  };
}

export function broadcastChirpStack(event: ChirpStackEvent): void {
  if (event.type === 'up') {
    rememberDevice({
      dev_eui: event.devEui,
      dev_addr: event.devAddr,
      device_name: event.deviceName,
      application_id: event.applicationId,
      application_name: event.applicationName,
    });
  }
  if (clients.size === 0) return;

  const show = (type: PacketType, gatewayIds: string[], fields: Partial<LivePacket>) => broadcast({
    timestamp: event.timestamp.getTime(),
    gateway_id: '',
    type,
    dev_eui: event.devEui,
    operator: event.applicationName ?? event.applicationId,
    data_rate: 'Unknown',
    frequency: 0,
    snr: 0,
    rssi: 0,
    payload_size: 0,
    airtime_ms: 0,
    ...fields,
    ...named(event.devEui),
  }, gatewayIds);

  switch (event.type) {
    case 'up':
      show('data', event.gatewayIds, {
        dev_addr: event.devAddr ?? undefined,
        data_rate: dataRate(event.spreadingFactor, event.bandwidth),
        frequency: event.frequency / 1_000_000,
        snr: event.snr,
        rssi: event.rssi,
        payload_size: event.payloadSize,
        airtime_ms: event.airtimeUs / 1000,
        f_cnt: event.fCnt ?? undefined,
        f_port: event.fPort ?? undefined,
        confirmed: event.confirmed ?? undefined,
      });
      break;
    case 'txack':
      show('tx_ack', event.gatewayId ? [event.gatewayId] : [], {
        gateway_id: event.gatewayId ?? '',
        gateway_name: event.gatewayId ? getGatewayMeta(event.gatewayId)?.name ?? undefined : undefined,
        data_rate: dataRate(event.spreadingFactor, event.bandwidth),
        frequency: event.frequency / 1_000_000,
        f_cnt: event.fCntDown ?? undefined,
        confirmed: true,
        tx_status: 'OK',
      });
      break;
    case 'ack':
      show('tx_ack', [], {
        f_cnt: event.fCntDown ?? undefined,
        confirmed: event.acknowledged,
        tx_status: event.acknowledged ? 'ACK' : 'NACK',
      });
      break;
    case 'down':
      show('downlink', [], {
        payload_size: event.payloadSize,
        f_port: event.fPort ?? undefined,
        confirmed: event.confirmed,
      });
  }
}
