import postgres from 'postgres';
import type { PostgresConfig } from '../types.js';

type Database = ReturnType<typeof connect>;
let sql: Database | null = null;

function connect(url: string) {
  return postgres(url, {
    max: 10,
    idle_timeout: 30,
    connect_timeout: 30,
    onnotice: () => {},
    // The default (about 5 MB) sends the aggregates over a week to disk: measured
    // 5.2 s against 3.0 s for the distinct frames of 7 days
    connection: { work_mem: '64MB' },
    // Counts (bigint) and sums (numeric) as numbers too, not as text: none is that large
    types: {
      number: {
        to: 0,
        from: [20, 21, 23, 26, 700, 701, 1700],
        serialize: (value: number) => String(value),
        parse: Number,
      },
    },
  });
}

export function initPostgres(config: PostgresConfig): void {
  sql = connect(config.url);
}

export function getDb(): Database {
  if (!sql) throw new Error('Postgres client not initialized');
  return sql;
}

// A query written as text (see sql.ts)
export async function query<T>(text: string, args: Array<string | number | string[]> = []): Promise<T[]> {
  return await getDb().unsafe(text, args) as unknown as T[];
}

export async function closePostgres(): Promise<void> {
  await sql?.end();
  sql = null;
}
