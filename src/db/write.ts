import { getDb } from './index.js';
import type { ChirpStackUplinkEvent, ParsedPacket } from '../types.js';

const BATCH_SIZE = 1000;
const FLUSH_INTERVAL_MS = 2000;
// While the database is away: about an hour of a busy network, then the oldest go
const MAX_PENDING = 100_000;

// Rows written together, every 2 seconds
class Batch<T> {
  private rows: T[] = [];
  private timer: NodeJS.Timeout | null = null;
  private writing = Promise.resolve();

  constructor(private readonly what: string, private readonly insert: (rows: T[]) => Promise<unknown>) {}

  add(row: T): void {
    this.rows.push(row);
    if (this.rows.length === BATCH_SIZE) void this.flush();
    else this.wait();
  }

  // One write at a time, in the order of arrival
  flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    return this.writing = this.writing.then(() => this.write(this.rows.splice(0)));
  }

  private wait(): void {
    this.timer ??= setTimeout(() => void this.flush(), FLUSH_INTERVAL_MS);
  }

  private async write(rows: T[]): Promise<void> {
    if (rows.length === 0) return;
    try {
      await this.insert(rows);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      if (!isRefused(err)) {
        console.error(`Failed to write ${rows.length} ${this.what}, trying again: ${reason}`);
        this.rows = [...rows, ...this.rows].slice(-MAX_PENDING);
        this.wait();
      } else if (rows.length > 1) {
        // One of them is wrong: found by halves, so that the others are written
        const middle = rows.length >> 1;
        await this.write(rows.slice(0, middle));
        await this.write(rows.slice(middle));
      } else {
        console.error(`Dropped one of the ${this.what}: ${reason}`);
      }
    }
  }
}

// The row itself is wrong (out of range, null where it cannot be), as opposed to a database
// that does not answer: trying again would change nothing
function isRefused(err: unknown): boolean {
  const code = String((err as { code?: unknown })?.code ?? '');
  return /^2[123]...$/.test(code) || code === 'UNDEFINED_VALUE' || err instanceof TypeError || err instanceof RangeError;
}

const packets = new Batch<Omit<ParsedPacket, 'border_gateway_id'>>('packets', rows => {
  const sql = getDb();
  return sql`INSERT INTO packets ${sql(rows)}`;
});

export function insertPacket({ border_gateway_id: _, ...row }: ParsedPacket): void {
  packets.add(row);
}

const chirpstackUplinks = new Batch<ChirpStackUplinkEvent>('ChirpStack uplinks', events => {
  const rows = events.map(e => ({
    timestamp: e.timestamp,
    dev_eui: e.devEui,
    dev_addr: e.devAddr,
    device_name: e.deviceName,
    application_id: e.applicationId,
    operator: e.applicationName ?? e.applicationId,
    frequency: e.frequency,
    spreading_factor: e.spreadingFactor,
    bandwidth: e.bandwidth,
    rssi: e.rssi,
    snr: e.snr,
    payload_size: e.payloadSize,
    airtime_us: e.airtimeUs,
    f_cnt: e.fCnt,
    f_port: e.fPort,
    confirmed: e.confirmed,
  }));

  // One row per device: its last event
  const devices = new Map<string, { dev_eui: string; packet_count: number }>();
  for (const e of events) {
    devices.set(e.devEui, {
      dev_eui: e.devEui,
      dev_addr: e.devAddr,
      device_name: e.deviceName,
      application_id: e.applicationId,
      application_name: e.applicationName,
      last_seen: e.timestamp,
      packet_count: (devices.get(e.devEui)?.packet_count ?? 0) + 1,
    } as { dev_eui: string; packet_count: number });
  }

  return getDb().begin(async tx => {
    const sql = tx as unknown as ReturnType<typeof getDb>; // the type loses its call signature
    await sql`INSERT INTO cs_packets ${sql(rows)}`;
    await sql`
      INSERT INTO cs_devices ${sql([...devices.values()])}
      ON CONFLICT (dev_eui) DO UPDATE SET
        dev_addr         = EXCLUDED.dev_addr,
        device_name      = EXCLUDED.device_name,
        application_id   = EXCLUDED.application_id,
        application_name = EXCLUDED.application_name,
        last_seen        = EXCLUDED.last_seen,
        packet_count     = cs_devices.packet_count + EXCLUDED.packet_count
    `;
  });
});

export function insertChirpStackUplink(event: ChirpStackUplinkEvent): void {
  chirpstackUplinks.add(event);
}

export async function flushWrites(): Promise<void> {
  await Promise.all([packets.flush(), chirpstackUplinks.flush()]);
}
