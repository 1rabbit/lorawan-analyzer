import type { ChirpStackEvent } from '../types.js';
import { radio, type RxInfo, type TxInfo } from './gateway.js';

// ChirpStack's application events: application/{id}/device/{DevEUI}/event/{up,txack,ack} and
// …/command/down, in JSON whatever the format of the gateways' topics. EUIs and addresses in
// uppercase, like those of the gateways' packets they are matched with.

export interface ApplicationMessage {
  time?: string;
  deviceInfo?: { devEui?: string; deviceName?: string; applicationId?: string; applicationName?: string };
  devAddr?: string;
  fCnt?: number;
  fPort?: number;
  fCntDown?: number;
  confirmed?: boolean;
  acknowledged?: boolean;
  data?: string;
  gatewayId?: string;
  txInfo?: TxInfo;
  rxInfo?: RxInfo[];
}

const number = (v: unknown): number | null => (v === undefined || v === null || isNaN(Number(v)) ? null : Number(v));

export function parseApplicationEvent(topic: string, message: ApplicationMessage): ChirpStackEvent | null {
  const payloadSize = Buffer.from(message.data ?? '', 'base64').length;

  // The command only holds what to send: who it is for is in the topic
  const command = /^application\/([^/]+)\/device\/([^/]+)\/command\/down$/.exec(topic);
  if (command) {
    return {
      type: 'down',
      devEui: command[2].toUpperCase(),
      deviceName: '',
      applicationId: command[1],
      applicationName: null,
      timestamp: new Date(),
      confirmed: message.confirmed === true,
      fPort: number(message.fPort),
      payloadSize,
    };
  }

  const device = message.deviceInfo;
  if (!device?.devEui) return null;
  const time = new Date(message.time ?? NaN);
  const base = {
    devEui: device.devEui.toUpperCase(),
    deviceName: device.deviceName ?? '',
    applicationId: device.applicationId ?? '',
    applicationName: device.applicationName ?? null,
    timestamp: isNaN(time.getTime()) ? new Date() : time,
  };
  // On the air the frame also has its header and MIC (12 bytes), and the FPort when there is
  // a payload. The MAC commands are not known here.
  const channel = radio(message.txInfo, payloadSize + (payloadSize > 0 ? 13 : 12));

  switch (topic.slice(topic.lastIndexOf('/') + 1)) {
    case 'up': {
      const rxInfo = message.rxInfo ?? [];
      return {
        type: 'up',
        ...base,
        devAddr: message.devAddr?.toUpperCase() ?? null,
        gatewayIds: rxInfo.map(rx => rx.gatewayId).filter(id => id !== undefined),
        rssi: Number(rxInfo[0]?.rssi) || 0,
        snr: Number(rxInfo[0]?.snr) || 0,
        frequency: channel.frequency,
        spreadingFactor: channel.spreading_factor,
        bandwidth: channel.bandwidth,
        payloadSize,
        airtimeUs: channel.airtime_us,
        fCnt: number(message.fCnt),
        fPort: number(message.fPort),
        confirmed: message.confirmed ?? null,
      };
    }
    case 'txack':
      return {
        type: 'txack',
        ...base,
        gatewayId: message.gatewayId ?? null,
        frequency: channel.frequency,
        spreadingFactor: channel.spreading_factor,
        bandwidth: channel.bandwidth,
        fCntDown: number(message.fCntDown),
      };
    case 'ack':
      return { type: 'ack', ...base, acknowledged: message.acknowledged === true, fCntDown: number(message.fCntDown) };
    default:
      return null;
  }
}
