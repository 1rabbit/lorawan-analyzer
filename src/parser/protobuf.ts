import type { DownlinkFrame, Lora, RxInfo, TxAck, TxInfo, UplinkFrame } from './gateway.js';

// ChirpStack's gateway messages (chirpstack-api, gw/gw.proto) in protobuf, decoded to the
// objects its JSON marshaler gives, so that one parser reads both formats. Only the fields
// used here; the others are skipped.

interface Field {
  no: number;
  value: number;   // a varint, on its low 32 bits
  bytes: Buffer;   // anything else
}

const NO_BYTES = Buffer.alloc(0);

// The fields of a message, in their order. Stops at what is not protobuf.
function* fields(data: Buffer): Generator<Field> {
  let at = 0;
  const varint = (): number => {
    let value = 0;
    // A negative int32 comes on 10 bytes: read to the end, its low 32 bits kept
    for (let shift = 0; at < data.length; shift += 7) {
      const byte = data[at++];
      if (shift < 32) value |= (byte & 0x7f) << shift;
      if (byte < 0x80) break;
    }
    return value >>> 0;
  };

  while (at < data.length) {
    const tag = varint();
    const no = tag >>> 3;
    let length: number;
    switch (tag & 7) {
      case 0: yield { no, value: varint(), bytes: NO_BYTES }; continue;
      case 1: length = 8; break;
      case 2: length = varint(); break;
      case 5: length = 4; break;
      default: return;
    }
    if (at + length > data.length) return;
    yield { no, value: 0, bytes: data.subarray(at, at + length) };
    at += length;
  }
}

const CODE_RATES: Record<number, string> = {
  1: 'CR_4_5', 2: 'CR_4_6', 3: 'CR_4_7', 4: 'CR_4_8', 10: 'CR_LI_4_5', 11: 'CR_LI_4_6', 12: 'CR_LI_4_8',
};

function decodeLora(data: Buffer): Lora {
  const lora: Lora = {};
  for (const f of fields(data)) {
    if (f.no === 1) lora.bandwidth = f.value;
    else if (f.no === 2) lora.spreadingFactor = f.value;
    else if (f.no === 5) lora.codeRate = CODE_RATES[f.value];
  }
  return lora;
}

// UplinkTxInfo and DownlinkTxInfo: only the place of the modulation differs
function decodeTxInfo(data: Buffer, modulationField: 2 | 3): TxInfo {
  const txInfo: TxInfo = {};
  for (const f of fields(data)) {
    if (f.no === 1) txInfo.frequency = f.value;
    else if (f.no === modulationField) {
      // 3: LoRa (4: FSK, 5: LR-FHSS)
      for (const m of fields(f.bytes)) if (m.no === 3) txInfo.modulation = { lora: decodeLora(m.bytes) };
    }
  }
  return txInfo;
}

function decodeRxInfo(data: Buffer): RxInfo {
  const metadata: Record<string, string> = {};
  const rxInfo: RxInfo = { metadata };
  for (const f of fields(data)) {
    switch (f.no) {
      case 1: rxInfo.gatewayId = f.bytes.toString(); break;
      case 6: rxInfo.rssi = f.value | 0; break;
      case 7: rxInfo.snr = f.bytes.readFloatLE(); break;
      case 12: {
        const location = { latitude: 0, longitude: 0 };
        for (const l of fields(f.bytes)) {
          if (l.no === 1) location.latitude = l.bytes.readDoubleLE();
          else if (l.no === 2) location.longitude = l.bytes.readDoubleLE();
        }
        rxInfo.location = location;
        break;
      }
      case 15: { // one entry of the map: 1 the key, 2 the value
        const entry = ['', '', ''];
        for (const m of fields(f.bytes)) if (m.no <= 2) entry[m.no] = m.bytes.toString();
        metadata[entry[1]] = entry[2];
        break;
      }
    }
  }
  return rxInfo;
}

export function decodeUplinkFrame(data: Buffer): UplinkFrame {
  const frame: UplinkFrame = {};
  for (const f of fields(data)) {
    if (f.no === 1) frame.phyPayload = f.bytes;
    else if (f.no === 4) frame.txInfo = decodeTxInfo(f.bytes, 2);
    else if (f.no === 5) frame.rxInfo = decodeRxInfo(f.bytes);
  }
  return frame;
}

export function decodeDownlinkFrame(data: Buffer): DownlinkFrame {
  const frame: DownlinkFrame = { items: [] };
  for (const f of fields(data)) {
    if (f.no === 3) frame.downlinkId = f.value;
    else if (f.no === 5) {
      const item: NonNullable<DownlinkFrame['items']>[number] = {};
      for (const i of fields(f.bytes)) {
        if (i.no === 1) item.phyPayload = i.bytes;
        else if (i.no === 3) item.txInfo = decodeTxInfo(i.bytes, 3);
      }
      frame.items!.push(item);
    }
  }
  return frame;
}

export function decodeTxAck(data: Buffer): TxAck {
  const ack: TxAck = { items: [] };
  for (const f of fields(data)) {
    if (f.no === 2) ack.downlinkId = f.value;
    else if (f.no === 5) {
      let status = 0; // protobuf does not send a 0
      for (const i of fields(f.bytes)) if (i.no === 1) status = i.value;
      ack.items!.push({ status });
    }
  }
  return ack;
}

// integration.UplinkEvent: only its gateways
export function decodeUplinkEventRxInfo(data: Buffer): RxInfo[] {
  const rxInfo: RxInfo[] = [];
  for (const f of fields(data)) if (f.no === 12) rxInfo.push(decodeRxInfo(f.bytes));
  return rxInfo;
}
