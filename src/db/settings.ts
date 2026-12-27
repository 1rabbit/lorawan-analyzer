import { getDb } from './index.js';
import type { HideRule } from '../types.js';

// What the API lets change

export interface CustomOperator {
  id: number;
  prefix: string;
  name: string;
  priority: number;
}

export async function getCustomOperators(): Promise<CustomOperator[]> {
  return await getDb()<CustomOperator[]>`
    SELECT id, prefix, name, priority FROM custom_operators ORDER BY priority DESC, id`;
}

export async function addCustomOperator(operator: Omit<CustomOperator, 'id'>): Promise<number> {
  const sql = getDb();
  const [row] = await sql<Array<{ id: number }>>`INSERT INTO custom_operators ${sql(operator)} RETURNING id`;
  return row.id;
}

export async function deleteCustomOperator(id: number): Promise<void> {
  await getDb()`DELETE FROM custom_operators WHERE id = ${id}`;
}

export async function getHideRules(): Promise<Array<{ id: number; rule_type: string; prefix: string; description: string | null }>> {
  return await getDb()<Array<{ id: number; rule_type: string; prefix: string; description: string | null }>>`
    SELECT id, rule_type, prefix, description FROM hide_rules ORDER BY id`;
}

export async function addHideRule({ type, prefix, description }: HideRule): Promise<number> {
  const [row] = await getDb()<Array<{ id: number }>>`
    INSERT INTO hide_rules (rule_type, prefix, description)
    VALUES (${type}, ${prefix}, ${description ?? null})
    RETURNING id`;
  return row.id;
}

export async function deleteHideRule(id: number): Promise<void> {
  await getDb()`DELETE FROM hide_rules WHERE id = ${id}`;
}
