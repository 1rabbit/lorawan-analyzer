import type { ParsedPacket } from '../types.js';

// The same transmission heard by another gateway: same device, counter, channel, spreading
// factor and size, within 2 s of the previous one. A retransmission comes later, after the
// receive windows. Marked on arrival, so that an airtime can be summed without comparing the
// packets with each other. Same rule in the migration, for the older rows.
const COPY_GAP_MS = 2000;
const lastHeard = new Map<string, number>();

export function markCopy(packet: ParsedPacket): void {
  if (packet.packet_type !== 'data' && packet.packet_type !== 'join_request') return;
  const key = [packet.packet_type, packet.dev_addr ?? packet.dev_eui, packet.f_cnt, packet.frequency,
    packet.spreading_factor, packet.payload_size].join('|');
  const now = packet.timestamp.getTime();
  const previous = lastHeard.get(key);
  // Set again at the end of the map: it stays in order of time, the old ones first
  lastHeard.delete(key);
  lastHeard.set(key, now);
  for (const [k, time] of lastHeard) {
    if (now - time <= COPY_GAP_MS) break;
    lastHeard.delete(k);
  }
  packet.is_copy = previous !== undefined && now - previous <= COPY_GAP_MS;
}
