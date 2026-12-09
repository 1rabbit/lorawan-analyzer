import postgres from 'postgres';
import type { PostgresConfig } from '../types.js';

let sql: ReturnType<typeof postgres> | null = null;

export function initPostgres(config: PostgresConfig): ReturnType<typeof postgres> {
  sql = postgres(config.url, {
    max: 10,
    idle_timeout: 30,
    connect_timeout: 30,
    onnotice: () => {},
    // The default (about 5 MB) sends the aggregates over a week to disk: measured
    // 5.2 s against 3.0 s for the distinct frames of 7 days
    connection: { work_mem: '64MB' },
  });
  return sql;
}

export function getDb(): ReturnType<typeof postgres> {
  if (!sql) {
    throw new Error('Postgres client not initialized');
  }
  return sql;
}

export async function closePostgres(): Promise<void> {
  if (sql) {
    await sql.end();
    sql = null;
  }
}
