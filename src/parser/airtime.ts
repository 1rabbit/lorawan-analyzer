// Time on air of a LoRa frame, in microseconds. Formulas of the Semtech SX1276 datasheet:
// explicit header and a preamble of 8 symbols, as LoRaWAN uses them.
export interface LoraFrame {
  spreadingFactor: number;
  bandwidth: number;      // Hz
  payloadSize: number;    // the whole PHYPayload, in bytes
  codingRate?: number;    // 1 to 4, for 4/5 to 4/8
  crc?: boolean;          // of the payload: on uplinks only
}

export function calculateAirtime({ spreadingFactor: sf, bandwidth, payloadSize, codingRate = 1, crc = true }: LoraFrame): number {
  const symbolUs = (2 ** sf / bandwidth) * 1_000_000;
  // Mandatory from 16 ms per symbol: SF11 and SF12 at 125 kHz, SF12 at 250 kHz
  const lowDataRateOptimize = symbolUs > 16_000 ? 1 : 0;

  const preamble = 8 + 4.25;
  const payload = 8 + Math.max(0, (codingRate + 4) *
    Math.ceil((8 * payloadSize - 4 * sf + 28 + (crc ? 16 : 0)) / (4 * (sf - 2 * lowDataRateOptimize))));

  return Math.round((preamble + payload) * symbolUs);
}

// 'CR_4_5' (ChirpStack v4), 'CR_LI_4_5' or '4/5'
export function parseCodingRate(codeRate: string | undefined): number {
  const match = /4[_/]([5-8])$/.exec(codeRate ?? '');
  return match ? Number(match[1]) - 4 : 1;
}
