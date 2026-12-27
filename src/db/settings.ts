import { getDb } from './index.js';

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
