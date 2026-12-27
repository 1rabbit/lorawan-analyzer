import type { GatewayInfo, ParsedPacket } from '../types.js';
import { calculateAirtime, parseCodingRate } from './airtime.js';
import { MType, parsePHYPayload } from './lorawan.js';
import { matchOperator } from '../operators/prefixes.js';
import { matchOperatorForJoinEui } from '../operators/join-eui.js';

// The frames of ChirpStack's gateway topics, as the JSON marshaler writes them; protobuf.ts
// decodes to the same objects (with the bytes themselves in place of base64)

export interface Lora {
  bandwidth?: number;
  spreadingFactor?: number;
  codeRate?: string;
}

export interface TxInfo {
  frequency?: number;
  modulation?: { lora?: Lora };
}

export interface RxInfo {
  gatewayId?: string;
  rssi?: number;
  snr?: number;
  location?: { latitude?: number; longitude?: number };
  metadata?: Record<string, string>;
}

export interface UplinkFrame {
  phyPayload?: string | Buffer;
  txInfo?: TxInfo;
  rxInfo?: RxInfo;
}

interface DownlinkItem {
  phyPayload?: string | Buffer;
  txInfo?: TxInfo;
}

export interface DownlinkFrame extends DownlinkItem {
  downlinkId?: number;
  items?: DownlinkItem[];
}

export interface TxAck {
  downlinkId?: number;
  items?: Array<{ status?: number | string }>;
}

function toBytes(payload: string | Buffer): Buffer {
  return typeof payload === 'string' ? Buffer.from(payload, 'base64') : payload;
}

// Channel and airtime of a frame of this size. Only LoRa has a spreading factor and a known
// airtime: not FSK nor LR-FHSS.
export function radio(txInfo: TxInfo | undefined, payloadSize: number, direction: 'up' | 'down' = 'up') {
  const lora = txInfo?.modulation?.lora;
  const bandwidth = Number(lora?.bandwidth) || 125_000;
  const spreadingFactor = Number(lora?.spreadingFactor) || null;
  return {
    frequency: Number(txInfo?.frequency) || 0,
    spreading_factor: spreadingFactor,
    bandwidth,
    airtime_us: spreadingFactor === null ? 0 : calculateAirtime({
      spreadingFactor,
      bandwidth,
      payloadSize,
      codingRate: parseCodingRate(lora?.codeRate),
      crc: direction === 'up',
    }),
  };
}

// Name and place of the gateway, from its own position or from Helium's metadata
export function gatewayInfo(rxInfo: RxInfo | undefined): GatewayInfo | null {
  const meta = rxInfo?.metadata ?? {};
  const name = meta.gateway_name || null;
  const places = [
    [rxInfo?.location?.latitude, rxInfo?.location?.longitude],
    [meta.gateway_lat, meta.gateway_long],
  ].map(([lat, lng]) => [parseFloat(String(lat)), parseFloat(String(lng))]);
  const place = places.find(([lat, lng]) => !isNaN(lat) && !isNaN(lng) && (lat !== 0 || lng !== 0));

  if (!name && !place) return null;
  return { name, latitude: place?.[0] ?? null, longitude: place?.[1] ?? null };
}

// Data and join requests; null for the rest (rejoins, proprietary frames)
export function parseUplink(frame: UplinkFrame, timestamp: Date, topicGatewayId: string): ParsedPacket | null {
  if (!frame.phyPayload) return null;
  const payload = toBytes(frame.phyPayload);
  const phy = parsePHYPayload(payload);
  const isJoin = phy?.mtype === MType.JoinRequest;
  const isData = phy?.mtype === MType.UnconfirmedDataUp || phy?.mtype === MType.ConfirmedDataUp;
  if (!phy || (!isJoin && !isData)) return null;

  const receiver = frame.rxInfo?.gatewayId || topicGatewayId;
  const relay = frame.rxInfo?.metadata?.relay_id;
  return {
    timestamp,
    gateway_id: relay || receiver,
    border_gateway_id: relay ? receiver : null,
    packet_type: isJoin ? 'join_request' : 'data',
    dev_addr: phy.devAddr ?? null,
    join_eui: phy.joinEui ?? null,
    dev_eui: phy.devEui ?? null,
    operator: isJoin ? matchOperatorForJoinEui(phy.joinEui!) : matchOperator(phy.devAddr!),
    ...radio(frame.txInfo, payload.length),
    rssi: Number(frame.rxInfo?.rssi) || 0,
    snr: Number(frame.rxInfo?.snr) || 0,
    payload_size: payload.length,
    f_cnt: phy.fCnt ?? null,
    f_port: phy.fPort ?? null,
    confirmed: isData ? phy.mtype === MType.ConfirmedDataUp : null,
    session_id: null,
    is_copy: null,
  };
}

// A downlink given to a gateway. It holds one item per receive window, tried in their order:
// the first one is kept.
export function parseDownlink(frame: DownlinkFrame, timestamp: Date, gatewayId: string): ParsedPacket | null {
  const item = frame.items?.find(i => i.phyPayload) ?? frame;
  if (!item.phyPayload) return null;
  const payload = toBytes(item.phyPayload);
  const phy = parsePHYPayload(payload);
  const isData = phy?.mtype === MType.UnconfirmedDataDown || phy?.mtype === MType.ConfirmedDataDown;
  const devAddr = isData ? phy.devAddr! : null;

  return {
    timestamp,
    gateway_id: gatewayId,
    border_gateway_id: null,
    packet_type: 'downlink',
    dev_addr: devAddr,
    join_eui: null,
    dev_eui: null,
    operator: devAddr ? matchOperator(devAddr) : 'Unknown',
    ...radio(item.txInfo, payload.length, 'down'),
    rssi: 0,
    snr: 0,
    payload_size: payload.length,
    f_cnt: frame.downlinkId ?? null,
    f_port: null,
    confirmed: isData ? phy.mtype === MType.ConfirmedDataDown : null,
    session_id: null,
    is_copy: null,
  };
}

// enum TxAckStatus, in its order. OK is shown as « ACK ».
const TX_ACK_STATUS = [
  'IGNORED', 'OK', 'TOO_LATE', 'TOO_EARLY', 'COLLISION_PACKET', 'COLLISION_BEACON', 'TX_FREQ',
  'TX_POWER', 'GPS_UNLOCKED', 'QUEUE_FULL', 'INTERNAL_ERROR', 'DUTY_CYCLE_OVERFLOW',
];
const IGNORED = 0;
const OK = 1;

// The gateway answers one status per item: sent as soon as one is OK. Refused for RX1 then
// sent on RX2 is not a failure; the items not tried are IGNORED.
export function parseTxAck(ack: TxAck, timestamp: Date, gatewayId: string): ParsedPacket {
  const statuses = (ack.items ?? []).map(({ status = IGNORED }) =>
    typeof status === 'number' ? status : TX_ACK_STATUS.indexOf(status.toUpperCase()));
  const status = statuses.length === 0 || statuses.includes(OK)
    ? OK
    : statuses.find(s => s !== IGNORED) ?? IGNORED;

  return {
    timestamp,
    gateway_id: gatewayId,
    border_gateway_id: null,
    packet_type: 'tx_ack',
    dev_addr: null,
    join_eui: null,
    dev_eui: null,
    operator: status === OK ? 'ACK' : TX_ACK_STATUS[status] ?? 'UNKNOWN',
    frequency: 0,
    spreading_factor: null,
    bandwidth: 125_000,
    rssi: 0,
    snr: 0,
    payload_size: 0,
    airtime_us: 0,
    f_cnt: ack.downlinkId ?? null,
    f_port: status,
    confirmed: null,
    session_id: null,
    is_copy: null,
  };
}
