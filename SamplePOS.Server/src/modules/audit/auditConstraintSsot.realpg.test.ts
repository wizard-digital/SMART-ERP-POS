/**
 * audit_log CHECK constraints must accept exactly the values shared/types/audit.ts allows.
 * A value the type allows but the DB rejects is silently dropped by safeLogAudit
 * ("Audit logging failed (non-fatal)"), so drift here means missing audit history.
 *
 * Local tenant DB only (TENANT_DATABASE_URL). Not production.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import pg from 'pg';

const TENANT_URL =
  process.env.TENANT_DATABASE_URL ||
  'postgresql://postgres:password@localhost:5432/pos_tenant_acme_store';

const root = join(process.cwd(), '..');

function unionMembers(source: string, typeName: string): string[] {
  const m = new RegExp(`export type ${typeName} =([\\s\\S]*?);`).exec(source);
  if (!m) throw new Error(`type ${typeName} not found`);
  return [...m[1].matchAll(/'([A-Z_]+)'/g)].map((x) => x[1]).sort();
}

async function constraintValues(pool: pg.Pool, name: string): Promise<string[]> {
  const r = await pool.query<{ d: string }>(
    `SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint
     WHERE conrelid = 'audit_log'::regclass AND conname = $1`,
    [name]
  );
  const def = r.rows[0]?.d ?? '';
  return [...def.matchAll(/'([A-Z_]+)'::/g)].map((x) => x[1]).sort();
}

describe('audit_log constraint SSOT (live)', () => {
  let pool: pg.Pool;
  const typesSrc = readFileSync(join(root, 'shared', 'types', 'audit.ts'), 'utf8');

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: TENANT_URL });
  });
  afterAll(async () => {
    await pool.end();
  });

  it('entity_type check equals EntityType', async () => {
    expect(await constraintValues(pool, 'audit_log_entity_type_check')).toEqual(
      unionMembers(typesSrc, 'EntityType')
    );
  });

  it('action check equals AuditAction', async () => {
    expect(await constraintValues(pool, 'audit_log_action_check')).toEqual(
      unionMembers(typesSrc, 'AuditAction')
    );
  });

  it('SALES_DEPARTMENT and TAX_OVERRIDE audit rows are accepted (rolled-back transaction)', async () => {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      const userId = (await c.query<{ id: string }>(`SELECT id FROM users ORDER BY created_at LIMIT 1`)).rows[0]?.id;
      const r = await c.query(
        `INSERT INTO audit_log (entity_type, entity_number, action, action_details, user_id, severity, category)
         VALUES ('SALES_DEPARTMENT', 'SALES_DEPARTMENT_POLICY', 'UPDATE', 'ssot probe', $1, 'INFO', 'CONFIGURATION'),
                ('SALE', 'SSOT-PROBE', 'TAX_OVERRIDE', 'ssot probe', $1, 'INFO', 'CONFIGURATION')
         RETURNING id`,
        [userId]
      );
      expect(r.rowCount).toBe(2);
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });

  it('migration 670 re-applies idempotently (schema version and constraint unchanged)', async () => {
    const sql = readFileSync(join(root, 'shared', 'sql', '670_audit_log_sales_department_entity.sql'), 'utf8');
    const before = (await pool.query<{ v: number }>(`SELECT MAX(version)::int AS v FROM schema_version`)).rows[0].v;
    const rowsBefore = (
      await pool.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM schema_version WHERE version = 670`)
    ).rows[0].n;
    await pool.query(sql);
    const after = (await pool.query<{ v: number }>(`SELECT MAX(version)::int AS v FROM schema_version`)).rows[0].v;
    const rowsAfter = (
      await pool.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM schema_version WHERE version = 670`)
    ).rows[0].n;
    expect({ before, after, rowsBefore, rowsAfter }).toEqual({
      before: after,
      after: before,
      rowsBefore: 1,
      rowsAfter: 1,
    });
    expect(await constraintValues(pool, 'audit_log_entity_type_check')).toContain('SALES_DEPARTMENT');
  });
});
