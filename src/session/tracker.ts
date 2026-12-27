import type { ParsedPacket } from '../types.js';

// Follows the devices behind the addresses. The air only gives a DevAddr, and several
// devices can use the same one at the same time: each is followed by its own frame counter.
//
// A session is one counter going up: a join, a reset or the end of the 16 bits starts a new
// one. So the frames missing in a session are the holes in its counter, nothing else.

// Silent for this long: the next frame starts a new session
export const STALE_HOURS = 4;
const STALE_MS = STALE_HOURS * 3600_000;
const CLEANUP_INTERVAL_MS = 5 * 60_000;

// A counter that went up by this much plus one frame per second of silence is still the
// same device; further away it is another one
const MAX_STEP = 50;
// The same frame coming late from another gateway
const LATE_STEP = 10;
const LATE_MS = 60_000;

// A device joins, then sends its first frames, heard by the same gateway: the join gives their
// DevEUI. Not to a counter already further, which only happens to be heard for the first time.
const JOIN_WINDOW_MS = 30_000;
const JOIN_MAX_FCNT = 10;

export interface Session {
  session_id: string;
  dev_addr: string;
  dev_eui: string | null;
  f_cnt: number;
  timestamp: number;
}

export class SessionTracker {
  private sessions = new Map<string, Session[]>();   // by DevAddr
  private joins: Array<{ dev_eui: string; gateway_id: string; timestamp: number }> = [];
  private timer = setInterval(() => this.cleanup(Date.now()), CLEANUP_INTERVAL_MS);

  // The sessions still alive when the analyzer stopped
  restore(sessions: Session[]): void {
    for (const session of sessions) this.add(session);
  }

  // Gives its session to an uplink, and the DevEUI when the join was heard
  process(packet: ParsedPacket): void {
    const now = packet.timestamp.getTime();
    if (packet.packet_type === 'join_request' && packet.dev_eui) {
      this.joins.push({ dev_eui: packet.dev_eui, gateway_id: packet.gateway_id, timestamp: now });
    } else if (packet.packet_type === 'data' && packet.dev_addr && packet.f_cnt !== null) {
      const session = this.find(packet.dev_addr, packet.f_cnt, packet.gateway_id, now);
      packet.session_id = session.session_id;
      packet.dev_eui = session.dev_eui;
    }
  }

  stop(): void {
    clearInterval(this.timer);
  }

  private find(devAddr: string, fCnt: number, gatewayId: string, now: number): Session {
    const known = (this.sessions.get(devAddr) ?? []).filter(s => now - s.timestamp <= STALE_MS);

    // The counter this frame continues: the nearest one below it
    let best: Session | null = null;
    let bestStep = Infinity;
    for (const session of known) {
      const step = (fCnt - session.f_cnt) & 0xffff;
      if (step < bestStep && step <= MAX_STEP + (now - session.timestamp) / 1000) {
        best = session;
        bestStep = step;
      }
    }
    if (best) {
      if (fCnt < best.f_cnt) best.session_id = this.newId(devAddr, now); // the 16 bits are over
      best.f_cnt = fCnt;
      best.timestamp = now;
      return best;
    }

    const late = known.find(s => ((s.f_cnt - fCnt) & 0xffff) <= LATE_STEP && now - s.timestamp <= LATE_MS);
    if (late) return late;

    const session: Session = {
      session_id: this.newId(devAddr, now),
      dev_addr: devAddr,
      dev_eui: fCnt <= JOIN_MAX_FCNT ? this.takeJoin(gatewayId, now) : null,
      f_cnt: fCnt,
      timestamp: now,
    };
    this.add(session);
    return session;
  }

  private add(session: Session): void {
    const sessions = this.sessions.get(session.dev_addr);
    if (sessions) sessions.push(session);
    else this.sessions.set(session.dev_addr, [session]);
  }

  // Two devices on the same address can start in the same second
  private newId(devAddr: string, now: number): string {
    const used = new Set(this.sessions.get(devAddr)?.map(s => s.session_id));
    let seconds = Math.floor(now / 1000);
    while (used.has(`${devAddr}_${seconds}`)) seconds++;
    return `${devAddr}_${seconds}`;
  }

  // The last device that joined through this gateway, given once
  private takeJoin(gatewayId: string, now: number): string | null {
    const join = this.joins.findLast(j => j.gateway_id === gatewayId && now - j.timestamp <= JOIN_WINDOW_MS);
    if (!join) return null;
    this.joins = this.joins.filter(j => j.dev_eui !== join.dev_eui);
    return join.dev_eui;
  }

  private cleanup(now: number): void {
    this.joins = this.joins.filter(j => now - j.timestamp <= JOIN_WINDOW_MS);
    for (const [devAddr, sessions] of this.sessions) {
      const alive = sessions.filter(s => now - s.timestamp <= STALE_MS);
      if (alive.length > 0) this.sessions.set(devAddr, alive);
      else this.sessions.delete(devAddr);
    }
  }
}
