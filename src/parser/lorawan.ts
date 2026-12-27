// What a LoRaWAN PHYPayload says without its keys

export enum MType {
  JoinRequest = 0,
  JoinAccept = 1,
  UnconfirmedDataUp = 2,
  UnconfirmedDataDown = 3,
  ConfirmedDataUp = 4,
  ConfirmedDataDown = 5,
  RejoinRequest = 6,
  Proprietary = 7,
}

export interface PhyPayload {
  mtype: MType;
  // Data frames
  devAddr?: string;
  fCnt?: number;
  fPort?: number;
  // Join requests
  joinEui?: string;
  devEui?: string;
}

// The addresses travel least significant byte first
function hex(bytes: Buffer): string {
  return Buffer.from(bytes).reverse().toString('hex').toUpperCase();
}

// Null when the frame is too short for its type
export function parsePHYPayload(payload: Buffer): PhyPayload | null {
  if (payload.length < 1) return null;
  const mtype: MType = payload[0] >> 5;

  switch (mtype) {
    // MHDR(1) JoinEUI(8) DevEUI(8) DevNonce(2) MIC(4)
    case MType.JoinRequest:
      if (payload.length < 23) return null;
      return { mtype, joinEui: hex(payload.subarray(1, 9)), devEui: hex(payload.subarray(9, 17)) };

    // MHDR(1) DevAddr(4) FCtrl(1) FCnt(2) FOpts(0-15) [FPort(1) FRMPayload] MIC(4)
    case MType.UnconfirmedDataUp:
    case MType.ConfirmedDataUp:
    case MType.UnconfirmedDataDown:
    case MType.ConfirmedDataDown: {
      if (payload.length < 12) return null;
      const fPortAt = 8 + (payload[5] & 0x0f);
      return {
        mtype,
        devAddr: hex(payload.subarray(1, 5)),
        fCnt: payload.readUInt16LE(6),
        fPort: payload.length > fPortAt + 4 ? payload[fPortAt] : undefined,
      };
    }

    default:
      return { mtype };
  }
}
