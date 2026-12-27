export interface Config {
  mqtt: MqttConfig;
  mqtt_servers: MqttConfig[];   // more brokers, beside the first one
  postgres: PostgresConfig;
  api: ApiConfig;
  operators: OperatorMapping[];
  hide_rules: HideRule[];
}

export interface MqttConfig {
  server: string;
  username: string;
  password: string;
  topic: string;
  format: 'protobuf' | 'json';
}

export interface PostgresConfig {
  url: string;
}

export interface ApiConfig {
  bind: string;
}

export interface OperatorMapping {
  prefix?: string | string[];   // none: only gives its color to a name (a ChirpStack application)
  name: string;
  priority?: number;
  known_devices?: boolean;
  color?: string;
}

export interface HideRule {
  type: 'dev_addr' | 'join_eui';
  prefix: string;
  description?: string;
}

export interface MyDeviceRange {
  type: 'dev_addr';
  prefix: string;
  description?: string;
}

// By DevAddr: the devices of these prefixes, or all the others
export interface DeviceFilter {
  mode: 'owned' | 'foreign';
  prefixes: Array<{ prefix: number; mask: number }>;
}

// What a request asks about
export interface Scope {
  hours: number;
  gatewayId: string | null;     // null: all the gateways, or those of the group
  groupName: string | null;     // '__none__': the gateways without a group
  filter: DeviceFilter | null;
  chirpstack: boolean;          // the ChirpStack devices, from their application events
}

// What a frame says of the gateway that received it
export interface GatewayInfo {
  name?: string | null;
  latitude?: number | null;
  longitude?: number | null;
}

export type PacketType = 'data' | 'join_request' | 'downlink' | 'tx_ack';

// A frame seen at a gateway: one row of the packets table
export interface ParsedPacket {
  timestamp: Date;
  gateway_id: string;
  border_gateway_id: string | null;   // relayed by a mesh: the border gateway, gateway_id is the relay
  packet_type: PacketType;
  dev_addr: string | null;
  join_eui: string | null;
  dev_eui: string | null;
  operator: string;                   // tx_ack: the name of the status
  frequency: number;                  // Hz
  spreading_factor: number | null;
  bandwidth: number;                  // Hz
  rssi: number;
  snr: number;
  payload_size: number;
  airtime_us: number;
  f_cnt: number | null;               // downlink and tx_ack: the id of the downlink
  f_port: number | null;              // tx_ack: the code of the status
  confirmed: boolean | null;
  session_id: string | null;
  is_copy: boolean | null;            // the same transmission, already heard by another gateway
}

// What the live feed sends to the pages
export interface LivePacket {
  timestamp: number;
  gateway_id: string;                 // '' when the event does not say which one
  gateway_name?: string;
  border_gateway_id?: string;
  type: PacketType;
  dev_addr?: string;
  dev_eui?: string;
  join_eui?: string;
  device_name?: string;
  operator: string;
  data_rate: string;
  frequency: number;                  // MHz
  snr: number;
  rssi: number;
  payload_size: number;
  airtime_ms: number;
  f_cnt?: number;
  f_port?: number;
  confirmed?: boolean;
  tx_status?: string;
  source?: 'chirpstack';
}

// ChirpStack's application events
interface ChirpStackEventBase {
  devEui: string;
  deviceName: string;
  applicationId: string;
  applicationName: string | null;
  timestamp: Date;
}

export interface ChirpStackUplinkEvent extends ChirpStackEventBase {
  type: 'up';
  devAddr: string | null;
  gatewayIds: string[];
  rssi: number;
  snr: number;
  frequency: number;                  // Hz
  spreadingFactor: number | null;
  bandwidth: number;                  // Hz
  payloadSize: number;                // of the application, without the LoRaWAN header
  airtimeUs: number;
  fCnt: number | null;
  fPort: number | null;
  confirmed: boolean | null;
}

// A gateway sent the downlink
export interface ChirpStackTxAckEvent extends ChirpStackEventBase {
  type: 'txack';
  gatewayId: string | null;
  frequency: number;
  spreadingFactor: number | null;
  bandwidth: number;
  fCntDown: number | null;
}

// The device acknowledged a confirmed downlink, or did not
export interface ChirpStackAckEvent extends ChirpStackEventBase {
  type: 'ack';
  acknowledged: boolean;
  fCntDown: number | null;
}

// A downlink put in the queue of a device (it carries no name)
export interface ChirpStackDownlinkEvent extends ChirpStackEventBase {
  type: 'down';
  confirmed: boolean;
  fPort: number | null;
  payloadSize: number;
}

export type ChirpStackEvent =
  ChirpStackUplinkEvent | ChirpStackTxAckEvent | ChirpStackAckEvent | ChirpStackDownlinkEvent;

// A device of ChirpStack, as its last uplink described it
export interface ChirpStackDevice {
  dev_eui: string;
  dev_addr: string | null;
  device_name: string;
  application_id: string;
  application_name: string | null;
}

// The answers of the API. packet_count counts the receptions: a frame heard by three gateways
// is three packets.

export interface GatewayStats {
  gateway_id: string;
  name: string | null;
  alias: string | null;
  group_name: string | null;
  first_seen: Date;
  last_seen: Date;
  latitude: number | null;
  longitude: number | null;
  packet_count: number;
  unique_devices: number;
  total_airtime_ms: number;
}

export interface OperatorStats {
  operator: string;
  packet_count: number;
  unique_devices: number;
  total_airtime_ms: number;
}

export interface DeviceStats {
  dev_addr: string;
  dev_eui?: string;                   // ChirpStack devices, with the four below
  device_name?: string;
  application_id?: string;
  application_name?: string | null;
  operator: string;
  packet_count: number;
  last_seen: Date;
  avg_rssi: number;
  min_rssi: number | null;            // null: not kept for the ChirpStack devices
  max_rssi: number | null;
  avg_snr: number;
  min_snr: number | null;
  max_snr: number | null;
  min_sf: number | null;
  max_sf: number | null;
  avg_interval_s: number;             // between two frames sent, heard or not
  missed_packets: number;
  loss_percent: number;               // of the frames
}

export interface LossStats {
  total_received: number;
  total_expected: number;
  total_missed: number;
  loss_percent: number;
  per_gateway: Array<{ gateway_id: string; received: number; missed: number; loss_percent: number }>;
}

export interface TimeSeriesPoint {
  timestamp: Date;
  value: number;
  group?: string;
}

export interface SpectrumStats {
  rx_airtime_us: number;
  rx_airtime_percent: number;
  tx_airtime_us: number;
  tx_duty_cycle_percent: number;
}

export interface DownlinkStats {
  downlinks: number;
  tx_ack_ok: number;
  tx_ack_failed: number;
  tx_ack_duty_cycle: number;
}
