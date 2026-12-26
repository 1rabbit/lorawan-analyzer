import { getDb } from './index.js';

export async function runMigrations(): Promise<void> {
  const sql = getDb();

  console.log('Running database migrations...');

  await sql`
    CREATE OR REPLACE FUNCTION dev_addr_uint32(addr TEXT) RETURNS BIGINT AS $$
      SELECT (
        get_byte(decode(addr, 'hex'), 3)::bigint |
        get_byte(decode(addr, 'hex'), 2)::bigint << 8 |
        get_byte(decode(addr, 'hex'), 1)::bigint << 16 |
        get_byte(decode(addr, 'hex'), 0)::bigint << 24
      )
    $$ LANGUAGE SQL IMMUTABLE
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS packets (
      timestamp        TIMESTAMPTZ NOT NULL,
      gateway_id       TEXT NOT NULL,
      packet_type      TEXT NOT NULL,
      dev_addr         TEXT,
      join_eui         TEXT,
      dev_eui          TEXT,
      operator         TEXT NOT NULL DEFAULT '',
      frequency        BIGINT NOT NULL,
      spreading_factor SMALLINT,
      bandwidth        INTEGER NOT NULL,
      rssi             SMALLINT NOT NULL,
      snr              REAL NOT NULL,
      payload_size     INTEGER NOT NULL,
      airtime_us       INTEGER NOT NULL,
      f_cnt            BIGINT,
      f_port           SMALLINT,
      confirmed        BOOLEAN,
      session_id       TEXT
    )
  `;

  await sql`SELECT create_hypertable('packets', 'timestamp', if_not_exists => TRUE)`;
  await sql`SELECT add_retention_policy('packets', INTERVAL '8 days', if_not_exists => TRUE)`;

  await sql`
    CREATE TABLE IF NOT EXISTS gateways (
      gateway_id  TEXT PRIMARY KEY,
      name        TEXT,
      alias       TEXT,
      group_name  TEXT,
      first_seen  TIMESTAMPTZ NOT NULL,
      last_seen   TIMESTAMPTZ NOT NULL,
      latitude    DOUBLE PRECISION,
      longitude   DOUBLE PRECISION
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS custom_operators (
      id       SERIAL PRIMARY KEY,
      prefix   TEXT NOT NULL,
      name     TEXT NOT NULL,
      priority INTEGER NOT NULL DEFAULT 0
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS hide_rules (
      id          SERIAL PRIMARY KEY,
      rule_type   TEXT NOT NULL,
      prefix      TEXT NOT NULL,
      description TEXT
    )
  `;

  await sql`
    CREATE MATERIALIZED VIEW IF NOT EXISTS packets_hourly
    WITH (timescaledb.continuous, timescaledb.materialized_only = false) AS
    SELECT
      time_bucket('1 hour', timestamp) AS hour,
      gateway_id,
      operator,
      packet_type,
      COUNT(*) AS packet_count,
      SUM(airtime_us) AS airtime_us_sum,
      COUNT(DISTINCT dev_addr) AS unique_devices
    FROM packets
    GROUP BY hour, gateway_id, operator, packet_type
  `;

  await sql`
    SELECT add_continuous_aggregate_policy('packets_hourly',
      start_offset      => INTERVAL '3 days',
      end_offset        => NULL,
      schedule_interval => INTERVAL '2 minutes',
      if_not_exists     => TRUE)
  `;
  await sql`SELECT add_retention_policy('packets_hourly', INTERVAL '8 days', if_not_exists => TRUE)`;

  await sql`
    CREATE MATERIALIZED VIEW IF NOT EXISTS packets_channel_sf_hourly
    WITH (timescaledb.continuous, timescaledb.materialized_only = false) AS
    SELECT
      time_bucket('1 hour', timestamp) AS hour,
      gateway_id,
      frequency,
      COALESCE(spreading_factor, 0) AS spreading_factor,
      COUNT(*) AS packet_count,
      SUM(airtime_us) AS airtime_us_sum
    FROM packets
    GROUP BY hour, gateway_id, frequency, spreading_factor
  `;

  await sql`
    SELECT add_continuous_aggregate_policy('packets_channel_sf_hourly',
      start_offset      => INTERVAL '3 days',
      end_offset        => NULL,
      schedule_interval => INTERVAL '2 minutes',
      if_not_exists     => TRUE)
  `;
  await sql`SELECT add_retention_policy('packets_channel_sf_hourly', INTERVAL '8 days', if_not_exists => TRUE)`;

  await sql`CREATE INDEX IF NOT EXISTS packets_gateway_ts_idx ON packets (gateway_id, timestamp DESC)`;
  await sql`CREATE INDEX IF NOT EXISTS packets_dev_addr_ts_idx ON packets (dev_addr, timestamp DESC) WHERE dev_addr IS NOT NULL`;
  // By packet type: only the rare types are looked up this way (joins, downlinks, tx_ack).
  // The index over every packet weighed 150 MB, three quarters of it for 'data'.
  await sql`CREATE INDEX IF NOT EXISTS packets_nondata_type_ts_idx ON packets (packet_type, timestamp DESC) WHERE packet_type <> 'data'`;
  await sql`DROP INDEX IF EXISTS packets_packet_type_ts_idx`;

  // One chunk per day (new chunks only): with the default of 7 days the retention of
  // 8 days kept up to 15, and a query over a day read a week-sized chunk
  await sql`SELECT set_chunk_time_interval('packets', INTERVAL '1 day')`;

  // Per hour, gateway, packet type, device and session: what the lists and counts over a
  // day or more read in place of the packets (about 30 times fewer rows). fcnt_min,
  // fcnt_max and frames (distinct FCnt) give the frames missed as heard by one gateway.
  await sql`
    CREATE MATERIALIZED VIEW IF NOT EXISTS packets_device_hourly
    WITH (timescaledb.continuous, timescaledb.materialized_only = false) AS
    SELECT
      time_bucket('1 hour', timestamp) AS hour,
      gateway_id,
      packet_type,
      dev_addr,
      operator,
      COALESCE(session_id, '') AS sid,
      COUNT(*) AS packet_count,
      SUM(airtime_us) AS airtime_us_sum,
      MIN(timestamp) AS first_seen,
      MAX(timestamp) AS last_seen,
      SUM(rssi) AS rssi_sum,
      MIN(rssi) AS rssi_min,
      MAX(rssi) AS rssi_max,
      SUM(snr::float8) AS snr_sum,
      MIN(snr) AS snr_min,
      MAX(snr) AS snr_max,
      MIN(spreading_factor) AS sf_min,
      MAX(spreading_factor) AS sf_max,
      MIN(f_cnt) AS fcnt_min,
      MAX(f_cnt) AS fcnt_max,
      COUNT(DISTINCT f_cnt) AS frames
    FROM packets
    GROUP BY 1, 2, 3, 4, 5, 6
  `;

  // Per hour, device and session, all gateways together: a frame heard by several
  // gateways counts once
  await sql`
    CREATE MATERIALIZED VIEW IF NOT EXISTS packets_frames_hourly
    WITH (timescaledb.continuous, timescaledb.materialized_only = false) AS
    SELECT
      time_bucket('1 hour', timestamp) AS hour,
      dev_addr,
      COALESCE(session_id, '') AS sid,
      MIN(f_cnt) AS fcnt_min,
      MAX(f_cnt) AS fcnt_max,
      COUNT(DISTINCT f_cnt) AS frames
    FROM packets
    WHERE packet_type = 'data' AND dev_addr IS NOT NULL AND f_cnt IS NOT NULL
    GROUP BY 1, 2, 3
  `;

  // Same transmission already heard by another gateway (isCopy() in queries.ts). The rows
  // from before the column are marked once, when it is created.
  const [{ exists }] = await sql<Array<{ exists: boolean }>>`
    SELECT EXISTS (SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'packets' AND column_name = 'is_copy') AS exists
  `;
  if (!exists) {
    console.log('Marking the packets heard by several gateways (once)...');
    await sql.begin(async t => {
      const tx = t as unknown as typeof sql; // the type loses its call signature
      await tx`ALTER TABLE packets ADD COLUMN is_copy BOOLEAN`;
      await tx`
        UPDATE packets p SET is_copy = TRUE
        FROM (
          SELECT tableoid AS chunk, ctid AS row, timestamp, timestamp - LAG(timestamp) OVER (
            PARTITION BY packet_type, COALESCE(dev_addr, dev_eui) COLLATE "C", f_cnt, frequency, spreading_factor, payload_size
            ORDER BY timestamp) AS gap
          FROM packets
          WHERE packet_type IN ('data', 'join_request')
        ) c
        WHERE c.gap <= INTERVAL '2 seconds' AND p.timestamp = c.timestamp AND p.tableoid = c.chunk AND p.ctid = c.row
      `;
    });
  }

  // Per hour, device and channel: the airtime of the devices, each transmission once.
  // device = the DevAddr of the data packets, the DevEUI of the join requests.
  await sql`
    CREATE MATERIALIZED VIEW IF NOT EXISTS packets_airtime_hourly
    WITH (timescaledb.continuous, timescaledb.materialized_only = false) AS
    SELECT
      time_bucket('1 hour', timestamp) AS hour,
      packet_type = 'join_request' AS is_join,
      CASE WHEN packet_type = 'data' THEN dev_addr ELSE dev_eui END AS device,
      frequency,
      SUM(airtime_us) AS airtime_us_sum
    FROM packets
    WHERE packet_type IN ('data', 'join_request') AND is_copy IS NOT TRUE
    GROUP BY 1, 2, 3, 4
  `;

  // No full refresh at startup for these (40 s): created with their data, then kept
  // by the policy
  for (const view of ['packets_device_hourly', 'packets_frames_hourly', 'packets_airtime_hourly']) {
    await sql`
      SELECT add_continuous_aggregate_policy(${view}::regclass,
        start_offset      => INTERVAL '3 days',
        end_offset        => NULL,
        schedule_interval => INTERVAL '2 minutes',
        if_not_exists     => TRUE)
    `;
    await sql`SELECT add_retention_policy(${view}::regclass, INTERVAL '8 days', if_not_exists => TRUE)`;
  }

  // Refresh continuous aggregates on startup so dashboards have data immediately
  await sql`CALL refresh_continuous_aggregate('packets_hourly', NULL, NULL)`;
  await sql`CALL refresh_continuous_aggregate('packets_channel_sf_hourly', NULL, NULL)`;

  // ChirpStack Devices packets table
  await sql`
    CREATE TABLE IF NOT EXISTS cs_packets (
      timestamp        TIMESTAMPTZ NOT NULL,
      dev_eui          TEXT NOT NULL,
      dev_addr         TEXT,
      device_name      TEXT NOT NULL DEFAULT '',
      application_id   TEXT NOT NULL DEFAULT '',
      operator         TEXT NOT NULL DEFAULT '',
      frequency        BIGINT NOT NULL,
      spreading_factor SMALLINT,
      bandwidth        INTEGER NOT NULL,
      rssi             SMALLINT NOT NULL,
      snr              REAL NOT NULL,
      payload_size     INTEGER NOT NULL,
      airtime_us       INTEGER NOT NULL,
      f_cnt            BIGINT,
      f_port           SMALLINT,
      confirmed        BOOLEAN
    )
  `;

  await sql`SELECT create_hypertable('cs_packets', 'timestamp', if_not_exists => TRUE)`;
  await sql`SELECT add_retention_policy('cs_packets', INTERVAL '8 days', if_not_exists => TRUE)`;

  // ChirpStack device metadata table (one row per devEUI)
  await sql`
    CREATE TABLE IF NOT EXISTS cs_devices (
      dev_eui          TEXT PRIMARY KEY,
      dev_addr         TEXT,
      device_name      TEXT NOT NULL,
      application_id   TEXT NOT NULL,
      application_name TEXT,
      last_seen        TIMESTAMPTZ NOT NULL,
      packet_count     BIGINT NOT NULL DEFAULT 0
    )
  `;

  await sql`CREATE INDEX IF NOT EXISTS cs_packets_dev_eui_ts_idx ON cs_packets (dev_eui, timestamp DESC)`;
  await sql`SELECT set_chunk_time_interval('cs_packets', INTERVAL '1 day')`;

  // ChirpStack gives the DevAddr in lowercase, the gateway packets carry it in uppercase:
  // stored in uppercase from now on (cs_packets keeps its old rows, compared with upper())
  await sql`UPDATE cs_devices SET dev_addr = upper(dev_addr) WHERE dev_addr IS NOT NULL AND dev_addr <> upper(dev_addr)`;

  // Per hour, device and DevAddr (a rejoin gives a new one, and a new frame counter)
  await sql`
    CREATE MATERIALIZED VIEW IF NOT EXISTS cs_packets_device_hourly
    WITH (timescaledb.continuous, timescaledb.materialized_only = false) AS
    SELECT
      time_bucket('1 hour', timestamp) AS hour,
      dev_eui,
      upper(dev_addr) AS dev_addr,
      operator,
      COUNT(*) AS packet_count,
      SUM(airtime_us) AS airtime_us_sum,
      SUM(rssi) AS rssi_sum,
      SUM(snr::float8) AS snr_sum,
      MIN(f_cnt) AS fcnt_min,
      MAX(f_cnt) AS fcnt_max,
      COUNT(DISTINCT f_cnt) AS frames
    FROM cs_packets
    GROUP BY 1, 2, 3, 4
  `;
  await sql`
    SELECT add_continuous_aggregate_policy('cs_packets_device_hourly',
      start_offset      => INTERVAL '3 days',
      end_offset        => NULL,
      schedule_interval => INTERVAL '2 minutes',
      if_not_exists     => TRUE)
  `;
  await sql`SELECT add_retention_policy('cs_packets_device_hourly', INTERVAL '8 days', if_not_exists => TRUE)`;

  console.log('Migrations complete');
}
