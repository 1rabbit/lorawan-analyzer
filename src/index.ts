import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { loadConfig } from './config.js';
import { closePostgres, initPostgres } from './db/index.js';
import { runMigrations } from './db/migrations.js';
import { loadGateways, updateGateway } from './db/gateways.js';
import { getChirpStackDevices } from './db/devices.js';
import { getLastSessions } from './db/packets.js';
import { getCustomOperators } from './db/settings.js';
import { flushWrites, insertChirpStackUplink, insertPacket } from './db/write.js';
import { connectMqtt, disconnectMqtt, type MqttHandlers } from './mqtt/consumer.js';
import { setOperators } from './operators/prefixes.js';
import { markCopy } from './session/copies.js';
import { SessionTracker, STALE_HOURS } from './session/tracker.js';
import { startApi } from './api/index.js';
import { broadcastChirpStack, broadcastPacket, rememberDevice } from './websocket/live.js';
import type { ChirpStackEvent, GatewayInfo, MyDeviceRange, OperatorMapping, ParsedPacket } from './types.js';

const CONFIG_PATH = resolve(process.env.CONFIG_PATH ?? './config.toml');

async function main(): Promise<void> {
  console.log('LoRaWAN Analyzer starting...');
  const config = loadConfig(CONFIG_PATH);

  initPostgres(config.postgres);
  await runMigrations();

  await loadGateways();
  await seedGateways(resolve(dirname(CONFIG_PATH), 'data', 'gateways.csv'));
  for (const device of await getChirpStackDevices()) rememberDevice(device);

  // Those of the API, then those of config.toml
  const reloadOperators = async () => setOperators([...await getCustomOperators(), ...config.operators]);
  await reloadOperators();

  const tracker = new SessionTracker();
  tracker.restore(await getLastSessions(STALE_HOURS));

  const handlers: MqttHandlers = {
    packet(packet, gateway) {
      tracker.process(packet);
      markCopy(packet);
      insertPacket(packet);
      broadcastPacket(packet);
      // A relayed packet: what the frame says of its gateway is about the border one
      seen(packet.border_gateway_id ?? packet.gateway_id, gateway);
      if (packet.border_gateway_id) seen(packet.gateway_id, null);
      logPacket(packet);
    },
    gateway: seen,
    chirpstack(event) {
      if (event.type === 'up') insertChirpStackUplink(event);
      broadcastChirpStack(event);
      logEvent(event);
    },
  };
  for (const server of [config.mqtt, ...config.mqtt_servers]) connectMqtt(server, handlers);

  await startApi(config.api.bind, { knownDevices: knownDevices(config.operators), reloadOperators });
  console.log('LoRaWAN Analyzer running');

  const shutdown = async () => {
    console.log('Shutting down...');
    tracker.stop();
    await disconnectMqtt();
    await flushWrites();
    await closePostgres();
    process.exit(0);
  };
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => shutdown().catch(fatal));
  }
}

// id,name,alias,group,latitude,longitude
async function seedGateways(csvPath: string): Promise<void> {
  if (!existsSync(csvPath)) return;
  for (const line of readFileSync(csvPath, 'utf8').trim().split('\n').slice(1)) {
    const [id, name, alias, group, latitude, longitude] = line.split(',').map(s => s.trim());
    const place = [latitude, longitude].map(parseFloat);
    if (id) {
      await updateGateway(id, {
        name: name || null,
        alias: alias || null,
        group_name: group || null,
        ...(!place.some(isNaN) && { latitude: place[0], longitude: place[1] }),
      }, false);
    }
  }
  console.log(`Seeded gateways from ${csvPath}`);
}

function knownDevices(operators: OperatorMapping[]): MyDeviceRange[] {
  return operators
    .filter(operator => operator.known_devices && operator.prefix)
    .flatMap(({ prefix, name }) => [prefix!].flat().map(p => ({ type: 'dev_addr' as const, prefix: p, description: name })));
}

function seen(gatewayId: string, info: GatewayInfo | null): void {
  updateGateway(gatewayId, info ?? {}).catch(err => console.error(`Error updating gateway ${gatewayId}:`, err));
}

function logPacket(p: ParsedPacket): void {
  const radio = `${p.operator} | SF${p.spreading_factor}`;
  const signal = `RSSI=${p.rssi}dBm SNR=${p.snr.toFixed(1)}dB`;
  const airtime = `${(p.airtime_us / 1000).toFixed(2)}ms`;
  const details = {
    data: () => `DevAddr=${p.dev_addr} FCnt=${p.f_cnt} FPort=${p.f_port} | ${radio} | ${signal} | ${airtime}`,
    join_request: () => `JoinEUI=${p.join_eui} DevEUI=${p.dev_eui} | ${radio} | ${signal}`,
    downlink: () => `DevAddr=${p.dev_addr ?? 'N/A'} | DL_ID=${p.f_cnt ?? 'N/A'} | ${radio} | TX | ${airtime}`,
    tx_ack: () => `DL_ID=${p.f_cnt ?? 'N/A'} | Status=${p.operator}`,
  };
  console.log(`[${p.gateway_id}] ${p.packet_type.padEnd(12)} | ${details[p.packet_type]()}`);
}

function logEvent(e: ChirpStackEvent): void {
  const device = `${e.deviceName} (${e.devEui})`;
  switch (e.type) {
    case 'up': return console.log(`[CS] ${device} FCnt=${e.fCnt} RSSI=${e.rssi}dBm`);
    case 'txack': return console.log(`[CS txack] ${device} FCntDown=${e.fCntDown} GW=${e.gatewayId}`);
    case 'ack': return console.log(`[CS ack] ${device} FCntDown=${e.fCntDown} ack=${e.acknowledged}`);
    case 'down': return console.log(`[CS down] ${e.devEui} fPort=${e.fPort} confirmed=${e.confirmed} size=${e.payloadSize}B`);
  }
}

function fatal(err: unknown): void {
  console.error('Fatal error:', err);
  process.exit(1);
}

main().catch(fatal);
