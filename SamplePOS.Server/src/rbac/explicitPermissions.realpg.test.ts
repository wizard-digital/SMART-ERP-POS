/**
 * Explicit RBAC: users hold exactly the permissions ticked on their assigned roles.
 * Runs migration 672 and the RBAC / user services against a scratch PostgreSQL database.
 */
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';
import pg from 'pg';
import { getAllPermissions } from './permissions.js';
import { RbacService } from './service.js';
import { loadAuthorizationContext, requireAnyPermission, requirePermission } from './middleware.js';
import { loadUserPermissionKeys } from '../authorization/serviceAuth.js';
import { AuthorizationService } from '../authorization/authorizationService.js';
import { requireGeneratedReport, requireReportPath } from '../modules/reports/reportAccess.js';
import { createUser, updateUser } from '../modules/users/userService.js';
import { listRecipientCandidateIds } from '../modules/notifications/notificationRepository.js';
import { restaurantRepository } from '../modules/restaurant/restaurantRepository.js';
import { WAREHOUSE_TRANSFER_READ_PERMISSIONS } from '@shared/utils/warehouseRbac.js';
import { resolveTransferPermissions } from '../modules/inventory/warehouse/transferPermissionUtils.js';

const ADMIN_URL = process.env.LOCAL_PG_ADMIN_URL || 'postgresql://postgres:password@localhost:5432/postgres';
const DB = `sp_rbac_${Date.now().toString(36)}`;
const SQL_DIR = resolve(process.cwd(), '..', 'shared', 'sql');
const SYS = '00000000-0000-0000-0000-000000000000';
const migration = readFileSync(resolve(SQL_DIR, '672_rbac_explicit_permissions.sql'), 'utf8');

let admin: pg.Client;
let pool: pg.Pool;
let reachable = false;

async function applyMigration() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(migration);
    await client.query('COMMIT');
  } finally {
    client.release();
  }
}

async function roleId(name: string): Promise<string> {
  return (await pool.query('SELECT id FROM rbac_roles WHERE name = $1', [name])).rows[0].id;
}

async function grants(id: string): Promise<Set<string>> {
  const { rows } = await pool.query('SELECT permission_key FROM rbac_role_permissions WHERE role_id = $1', [id]);
  return new Set(rows.map((r) => r.permission_key));
}

async function rawUser(email: string, role: string): Promise<string> {
  const { rows } = await pool.query(
    `INSERT INTO users (email, password_hash, full_name, role, user_number)
     VALUES ($1, 'x', $1, $2, 'USR-' || nextval('user_number_seq')) RETURNING id`,
    [email, role],
  );
  return rows[0].id;
}

async function rawRole(name: string, keys: string[]): Promise<string> {
  const { rows } = await pool.query(
    `INSERT INTO rbac_roles (name, description, created_by, updated_by) VALUES ($1, '', $2, $2) RETURNING id`,
    [name, SYS],
  );
  for (const key of keys) {
    await pool.query('INSERT INTO rbac_role_permissions (role_id, permission_key, granted_by) VALUES ($1, $2, $3)', [
      rows[0].id,
      key,
      SYS,
    ]);
  }
  return rows[0].id;
}

beforeAll(async () => {
  admin = new pg.Client({ connectionString: ADMIN_URL, connectionTimeoutMillis: 3000 });
  try {
    await admin.connect();
  } catch {
    return;
  }
  reachable = true;
  await admin.query(`CREATE DATABASE ${DB}`);
  const url = new URL(ADMIN_URL);
  url.pathname = `/${DB}`;
  pool = new pg.Pool({ connectionString: url.toString(), max: 5 });
  await pool.query(`
    CREATE SEQUENCE user_number_seq;
    CREATE TABLE users (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      full_name TEXT NOT NULL,
      role VARCHAR(20) NOT NULL CHECK (role IN ('ADMIN', 'MANAGER', 'CASHIER', 'STAFF')),
      is_active BOOLEAN NOT NULL DEFAULT true,
      user_number TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE schema_version (version INTEGER PRIMARY KEY, applied_at TIMESTAMPTZ DEFAULT NOW());
  `);
  await pool.query(readFileSync(resolve(SQL_DIR, '20260102_rbac_tables.sql'), 'utf8'));
}, 120000);

afterAll(async () => {
  if (!reachable) return;
  await new Promise((r) => setTimeout(r, 200));
  pool?.on('error', () => undefined);
  await pool?.end();
  await admin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  await admin.end();
}, 120000);

const pgIt = (name: string, fn: () => Promise<void>) =>
  it(name, async () => {
    if (!reachable) throw new Error('Local PostgreSQL is required for this test');
    await fn();
  }, 60000);

describe('migration 672', () => {
  pgIt('is additive and idempotent and assigns unassigned users', async () => {
    const blanket = await rawRole('Blanket', ['reports.read', 'accounting.read', 'accounting.create', 'settings.update']);
    const specific = await rawRole('Specific', ['reports.read', 'reports.sales_view']);
    const warehouse = await rawRole('Warehouse', ['inventory.read', 'inventory.approve']);
    const cashier = await rawUser('cashier@old', 'CASHIER');
    const staff = await rawUser('staff@old', 'STAFF');
    const legacyAdmin = await rawUser('admin@old', 'ADMIN');
    const custom = await rawUser('custom@old', 'CASHIER');
    await pool.query('INSERT INTO rbac_user_roles (user_id, role_id, assigned_by) VALUES ($1, $2, $3)', [custom, specific, SYS]);
    await pool.query(
      `INSERT INTO rbac_user_roles (user_id, role_id, assigned_by, is_active) VALUES ($1, $2, $3, false)`,
      [cashier, await roleId('Cashier'), SYS],
    );

    const before = (await pool.query('SELECT role_id, permission_key FROM rbac_role_permissions')).rows;
    await applyMigration();
    const after = (await pool.query('SELECT role_id, permission_key FROM rbac_role_permissions')).rows;
    const key = (r: { role_id: string; permission_key: string }) => `${r.role_id}:${r.permission_key}`;
    const afterKeys = new Set(after.map(key));
    expect(before.filter((r) => !afterKeys.has(key(r)))).toEqual([]);

    expect([...(await grants(await roleId('Super Administrator')))].sort()).toEqual(
      expect.arrayContaining(getAllPermissions().map((p) => p.key)),
    );

    const b = await grants(blanket);
    for (const k of ['invoices.read', 'pricing.read', 'pricing.manage', 'accounting.chart_manage', 'reports.financial_view', 'reports.export']) {
      expect(b.has(k)).toBe(true);
    }
    expect([...(await grants(specific))].sort()).toEqual(['reports.read', 'reports.sales_view']);
    expect([...(await grants(warehouse))].sort()).toEqual(
      ['inventory.approve', 'inventory.read', ...WAREHOUSE_TRANSFER_READ_PERMISSIONS].sort(),
    );

    const rolesOf = async (userId: string) =>
      (await pool.query(
        `SELECT r.name FROM rbac_user_roles ur JOIN rbac_roles r ON r.id = ur.role_id WHERE ur.user_id = $1 AND ur.is_active`,
        [userId],
      )).rows.map((r) => r.name);
    expect(await rolesOf(cashier)).toEqual(['Cashier']);
    expect((await pool.query('SELECT count(*)::int n FROM rbac_user_roles WHERE user_id = $1', [cashier])).rows[0].n).toBe(1);
    expect(await rolesOf(staff)).toEqual(['Staff']);
    const staffKeys = await grants(await roleId('Staff'));
    expect(staffKeys.has('sales.read')).toBe(true);
    expect(staffKeys.has('reports.financial_view')).toBe(true);
    expect(staffKeys.has('sales.void')).toBe(false);
    expect([...staffKeys].some((k) => k.startsWith('ownership.'))).toBe(false);
    expect(await rolesOf(legacyAdmin)).toEqual(['Super Administrator']);
    expect(await rolesOf(custom)).toEqual(['Specific']);

    const audit = (await pool.query('SELECT count(*)::int n FROM rbac_audit_logs')).rows[0].n;
    await applyMigration();
    expect((await pool.query('SELECT count(*)::int n FROM rbac_role_permissions')).rows[0].n).toBe(after.length);
    expect((await pool.query('SELECT count(*)::int n FROM rbac_audit_logs')).rows[0].n).toBe(audit);
  });
});

describe('runtime enforcement', () => {
  function appFor(userId: string, role = 'ADMIN') {
    const app = express();
    app.use(express.json());
    app.use((req: Request, _res: Response, next: NextFunction) => {
      req.user = { id: userId, role } as Request['user'];
      req.tenantPool = pool;
      next();
    }, loadAuthorizationContext);
    const ok = (_req: Request, res: Response) => res.json({ ok: true });
    app.get('/void', requirePermission('sales.void'), ok);
    app.get('/any', requireAnyPermission(['inventory.read', 'sales.void']), ok);
    app.get('/sales-report', requireReportPath('/sales'), ok);
    app.get('/profit', requireReportPath('/profit-loss'), ok);
    app.post('/reorder-pdf', requireReportPath('/reorder-dashboard/pdf'), ok);
    app.post('/generate', requireGeneratedReport, ok);
    app.get('/transfer', async (req, res) => {
      res.json([...(await resolveTransferPermissions(req))].sort());
    });
    return app;
  }

  pgIt('follows ticks as they are added and removed', async () => {
    const rbac = new RbacService(pool);
    const role = await rbac.createRole({ name: 'Clerk', description: 'Clerk', permissionKeys: ['sales.read', 'reports.sales_view'] }, SYS);
    const user = await createUser(pool, { email: 'clerk@t.co', password: 'Secret123!', fullName: 'Clerk', rbacRoleId: role.id, isActive: true });
    const app = appFor(user.id);

    // Legacy ADMIN on the token grants nothing.
    expect((await request(app).get('/void')).status).toBe(403);
    expect((await request(app).get('/any')).status).toBe(403);
    expect(await new AuthorizationService(rbac).hasPermission({ id: user.id, legacyRole: 'ADMIN' }, 'sales.void')).toBe(false);
    expect(await rbac.checkPermission(user.id, 'sales.void')).toBe(false);

    expect((await request(app).get('/sales-report')).status).toBe(200);
    expect((await request(app).get('/sales-report?format=pdf')).status).toBe(403);
    expect((await request(app).get('/profit')).status).toBe(403);
    expect((await request(app).post('/generate').send({ reportType: 'SALES_REPORT' })).status).toBe(200);
    expect((await request(app).post('/generate').send({ reportType: 'PROFIT_LOSS' })).status).toBe(403);
    expect((await request(app).post('/generate').send({ reportType: 'SALES_REPORT', format: 'csv' })).status).toBe(403);

    await rbac.updateRole(role.id, { permissionKeys: ['sales.void', 'reports.sales_view', 'reports.inventory_view', 'reports.export'] }, SYS);
    expect((await request(app).get('/void')).status).toBe(200);
    expect((await request(app).get('/sales-report?format=pdf')).status).toBe(200);
    expect((await request(app).post('/reorder-pdf')).status).toBe(200);
    expect([...(await loadUserPermissionKeys(pool, user.id))].sort()).toEqual(
      ['reports.export', 'reports.inventory_view', 'reports.sales_view', 'sales.void'],
    );

    await rbac.updateRole(role.id, { permissionKeys: ['sales.read', 'reports.read'] }, SYS);
    expect((await rbac.getAllRoles()).find((r) => r.id === role.id)?.permissionCount).toBe(1);
    expect((await request(app).get('/void')).status).toBe(403);
    expect((await request(app).get('/sales-report')).status).toBe(403);
    expect((await request(app).post('/generate').send({ reportType: 'UNKNOWN' })).status).toBe(403);

    await rbac.updateRole(role.id, { permissionKeys: ['inventory.approve', 'inventory.transfer.receive'] }, SYS);
    expect((await request(app).get('/transfer')).body).toEqual(['inventory.transfer.receive']);

    await rbac.removeRoleFromUser({ userId: user.id, roleId: role.id, scopeType: 'global' }, SYS);
    expect((await loadUserPermissionKeys(pool, user.id)).size).toBe(0);
    expect((await request(app).get('/any')).status).toBe(403);
  });

  pgIt('lists notification recipients and waiters only from ticked permissions', async () => {
    const rbac = new RbacService(pool);
    const legacyAdmin = await rawUser('noadmin@t.co', 'ADMIN');
    const legacyManager = await rawUser('nomgr@t.co', 'MANAGER');
    const server = await rawUser('server@t.co', 'STAFF');
    const role = await rbac.createRole({ name: 'Floor', description: 'Floor', permissionKeys: ['restaurant.order', 'expenses.approve'] }, SYS);
    await rbac.assignRoleToUser({ userId: server, roleId: role.id }, SYS);
    const waiters = async () => (await restaurantRepository.listAssignableWaiters(pool)).map((w) => w.id);

    let recipients = await listRecipientCandidateIds(pool, 'expenses.approve', null);
    expect(recipients).toContain(server);
    expect(recipients).not.toContain(legacyAdmin);
    expect(recipients).not.toContain(legacyManager);
    expect(await waiters()).toContain(server);
    expect(await waiters()).not.toContain(legacyAdmin);
    expect(await waiters()).not.toContain(legacyManager);

    await rbac.updateRole(role.id, { permissionKeys: ['sales.read'] }, SYS);
    recipients = await listRecipientCandidateIds(pool, 'expenses.approve', null);
    expect(recipients).not.toContain(server);
    expect(await waiters()).not.toContain(server);

    await rbac.updateRole(role.id, { permissionKeys: ['restaurant.order'] }, SYS);
    await pool.query('UPDATE rbac_roles SET is_active = false WHERE id = $1', [role.id]);
    expect(await waiters()).not.toContain(server);
  });

  pgIt('keeps one assignment per role across null and global scopes', async () => {
    const rbac = new RbacService(pool);
    const user = await rawUser('scope@t.co', 'STAFF');
    const cashier = await roleId('Cashier');
    await rbac.assignRoleToUser({ userId: user, roleId: cashier }, SYS);
    await rbac.assignRoleToUser({ userId: user, roleId: cashier, scopeType: 'global' }, SYS);
    expect((await pool.query('SELECT count(*)::int n FROM rbac_user_roles WHERE user_id = $1', [user])).rows[0].n).toBe(1);
    expect((await pool.query('SELECT role FROM users WHERE id = $1', [user])).rows[0].role).toBe('CASHIER');
    expect(await rbac.checkPermission(user, 'pos.read')).toBe(true);
  });
});

describe('user role assignment', () => {
  pgIt('assigns an RBAC role to every new user and preserves multi-role users on re-save', async () => {
    const rbac = new RbacService(pool);
    const created = (await createUser(pool, { email: 'new@t.co', password: 'Secret123!', fullName: 'New', role: 'CASHIER', isActive: true })) as {
      id: string;
      rbacRoleId?: string;
      rbacRoleNames?: string[];
    };
    expect(created.rbacRoleNames).toEqual(['Cashier']);

    const extra = await roleId('Auditor');
    await rbac.assignRoleToUser({ userId: created.id, roleId: extra }, SYS);
    for (let i = 0; i < 2; i++) {
      const saved = (await updateUser(pool, created.id, { rbacRoleId: created.rbacRoleId, fullName: 'New' })) as typeof created;
      expect([...(saved.rbacRoleNames ?? [])].sort()).toEqual(['Auditor', 'Cashier']);
    }
    const renamed = (await updateUser(pool, created.id, { role: 'CASHIER', fullName: 'Again' })) as typeof created;
    expect([...(renamed.rbacRoleNames ?? [])].sort()).toEqual(['Auditor', 'Cashier']);

    const moved = (await updateUser(pool, created.id, { rbacRoleId: await roleId('Manager') })) as typeof created & { role: string };
    expect(moved.rbacRoleNames).toEqual(['Manager']);
    expect(moved.role).toBe('MANAGER');
  });
});

describe('default system roles', () => {
  pgIt('already hold every permission migration 672 would translate', async () => {
    const { tenantService } = await import('../modules/platform/tenantService.js');
    await pool.query('DELETE FROM users; DELETE FROM rbac_roles');
    await tenantService.seedDefaultRbac(pool);
    const before = (await pool.query('SELECT count(*)::int n FROM rbac_role_permissions')).rows[0].n;
    await applyMigration();
    const added = (
      await pool.query(
        `SELECT r.name, l.new_state FROM rbac_audit_logs l JOIN rbac_roles r ON r.id = l.target_role_id
          WHERE l.action = 'role_permissions_updated'`,
      )
    ).rows;
    expect(added).toEqual([]);
    expect((await pool.query('SELECT count(*)::int n FROM rbac_role_permissions')).rows[0].n).toBe(before);
  });
});
