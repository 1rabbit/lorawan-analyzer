import mqtt, { type MqttClient } from 'mqtt';
import type { ChirpStackEvent, GatewayInfo, MqttConfig, ParsedPacket } from '../types.js';
import { gatewayInfo, parseDownlink, parseTxAck, parseUplink } from '../parser/gateway.js';
import type { RxInfo } from '../parser/gateway.js';
import { decodeDownlinkFrame, decodeTxAck, decodeUplinkEventRxInfo, decodeUplinkFrame } from '../parser/protobuf.js';
import { parseApplicationEvent, type ApplicationMessage } from '../parser/application.js';

// What the brokers' messages become
export interface MqttHandlers {
  packet(packet: ParsedPacket, gateway: GatewayInfo | null): void;
  gateway(gatewayId: string, info: GatewayInfo): void;    // seen in the application events
  chirpstack(event: ChirpStackEvent): void;
}

const clients: MqttClient[] = [];

// Connects in the background, again every 5 s when the broker is lost
export function connectMqtt(config: MqttConfig, handlers: MqttHandlers): void {
  console.log(`Connecting to MQTT broker: ${config.server}`);
  const client = mqtt.connect(config.server, {
    username: config.username || undefined,
    password: config.password || undefined,
    reconnectPeriod: 5000,
    connectTimeout: 30000,
  });
  clients.push(client);

  client.on('connect', () => {
    console.log(`MQTT connected: ${config.server}`);
    client.subscribe(config.topic, { qos: 0 }, (err) => {
      if (err) console.error(`MQTT subscribe error for ${config.topic}:`, err);
      else console.log(`Subscribed to: ${config.topic}`);
    });
  });
  client.on('error', (err) => console.error(`MQTT error (${config.server}):`, err.message));
  client.on('reconnect', () => console.log(`MQTT reconnecting: ${config.server}`));
  client.on('message', (topic, message) => {
    try {
      handleMessage(topic, message, config.format, handlers);
    } catch (err) {
      console.error(`Error handling a message of ${topic}:`, err);
    }
  });
}

export async function disconnectMqtt(): Promise<void> {
  await Promise.all(clients.splice(0).map(client => client.endAsync()));
}

export function handleMessage(topic: string, message: Buffer, format: MqttConfig['format'], handlers: MqttHandlers): void {
  if (topic.startsWith('application/')) {
    handleApplicationMessage(topic, message, handlers);
    return;
  }

  // …/gateway/{id}/event/up, with or without a region before
  const match = /(?:^|\/)gateway\/([^/]+)\/((?:event|command)\/[^/]+)/.exec(topic);
  if (!match) return;
  const [, gatewayId, kind] = match;
  const now = new Date();
  const read = <T>(decode: (data: Buffer) => T): T =>
    format === 'json' ? JSON.parse(message.toString()) : decode(message);

  switch (kind) {
    case 'event/up': {
      const frame = read(decodeUplinkFrame);
      const packet = parseUplink(frame, now, gatewayId);
      if (packet) handlers.packet(packet, gatewayInfo(frame.rxInfo));
      break;
    }
    case 'command/down': {
      const packet = parseDownlink(read(decodeDownlinkFrame), now, gatewayId);
      if (packet) handlers.packet(packet, null);
      break;
    }
    case 'event/ack': // the gateway sent the downlink, or refused it
      handlers.packet(parseTxAck(read(decodeTxAck), now, gatewayId), null);
      break;
    case 'event/stats':
      break;
    default:
      console.warn('Unknown event type for topic:', topic);
  }
}

function handleApplicationMessage(topic: string, message: Buffer, handlers: MqttHandlers): void {
  const isUplink = topic.endsWith('/event/up');
  if (!isUplink && !/\/(event\/(txack|ack)|command\/down)$/.test(topic)) return;

  let json: ApplicationMessage | null = null;
  try {
    json = JSON.parse(message.toString());
  } catch {
    // An integration in protobuf: only its gateways are read
  }

  if (isUplink) {
    const rxInfo: RxInfo[] = json ? json.rxInfo ?? [] : decodeUplinkEventRxInfo(message);
    for (const rx of rxInfo) {
      const info = gatewayInfo(rx);
      if (rx.gatewayId && info) handlers.gateway(rx.gatewayId, info);
    }
  }
  const event = json && parseApplicationEvent(topic, json);
  if (event) handlers.chirpstack(event);
}
