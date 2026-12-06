/**
 * Trusted trading partners + this tenant's signing identity.
 */
import type { Pool, PoolClient } from 'pg';
import type { AuditContext } from '../../../../shared/types/audit.js';
import {
  PRODUCT_CREATE_POLICIES,
  SPTX_SIGNATURE_ALGORITHM,
  type ProductCreatePolicy,
  type RegisterTradingPartnerInput,
  type SigningKeySummary,
  type TenantIdentityCard,
  type TradingPartner,
} from '../../../../shared/cross-tenant-transfer/index.js';
import { BusinessError, NotFoundError, ValidationError } from '../../middleware/errorHandler.js';
import * as auditService from '../audit/auditService.js';
import {
  crossTenantSettingsRepository,
  signingKeyRepository,
  tradingPartnerRepository,
  transferEventRepository,
  type SigningKeyRow,
} from './crossTenantRepository.js';
import { fingerprintPublicKey, generateSigningKey, isValidPublicKeyBase64 } from './sptxCrypto.js';

export interface TenantIdentity {
  tenantId: string;
  tenantSlug: string;
  tenantName: string;
}

export interface Actor {
  userId: string;
  userRole?: string | null;
  audit?: AuditContext;
}

function auditCtx(actor: Actor): AuditContext {
  return actor.audit ?? { userId: actor.userId, userRole: actor.userRole ?? undefined };
}

function toSummary(k: SigningKeyRow): SigningKeySummary {
  return {
    id: k.id,
    keyId: k.keyId,
    algorithm: k.algorithm,
    publicKey: k.publicKey,
    fingerprint: k.fingerprint,
    version: k.version,
    status: k.status,
    createdAt: k.createdAt,
    retiredAt: k.retiredAt,
  };
}

export const tradingPartnerService = {
  // ----- Signing identity ---------------------------------------------------

  /** Returns the active key, generating the first one lazily (idempotent under concurrency). */
  async ensureActiveSigningKey(pool: Pool, tenant: TenantIdentity, actor: Actor | null): Promise<SigningKeyRow> {
    const existing = await signingKeyRepository.getActive(pool);
    if (existing) return existing;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('cross_tenant_signing_keys'))`);
      const again = await signingKeyRepository.getActive(client);
      if (again) {
        await client.query('COMMIT');
        return again;
      }
      const created = await createKeyInTx(client, tenant, actor, 'INITIAL');
      await client.query('COMMIT');
      return created;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  },

  async rotateSigningKey(pool: Pool, tenant: TenantIdentity, actor: Actor, reason: string): Promise<SigningKeySummary> {
    if (!reason?.trim()) throw new ValidationError('Rotation reason is required');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('cross_tenant_signing_keys'))`);
      await signingKeyRepository.retireActive(client);
      const created = await createKeyInTx(client, tenant, actor, 'ROTATION', reason);
      await client.query('COMMIT');
      return toSummary(created);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  },

  async listSigningKeys(pool: Pool): Promise<SigningKeySummary[]> {
    return (await signingKeyRepository.list(pool)).map(toSummary);
  },

  async getIdentityCard(pool: Pool, tenant: TenantIdentity, actor: Actor | null): Promise<TenantIdentityCard> {
    const key = await tradingPartnerService.ensureActiveSigningKey(pool, tenant, actor);
    return {
      tenantId: tenant.tenantId,
      tenantSlug: tenant.tenantSlug,
      tenantName: tenant.tenantName,
      keyId: key.keyId,
      keyAlgorithm: key.algorithm,
      publicKey: key.publicKey,
      keyFingerprint: key.fingerprint,
      keyVersion: key.version,
    };
  },

  // ----- Partners -----------------------------------------------------------

  async list(pool: Pool): Promise<TradingPartner[]> {
    return tradingPartnerRepository.list(pool);
  },

  async getById(pool: Pool, id: string): Promise<TradingPartner> {
    const p = await tradingPartnerRepository.getById(pool, id);
    if (!p) throw new NotFoundError('Trading partner');
    return p;
  },

  /**
   * Register a partner from its identity card. Created ACTIVE by the registering user
   * (who must hold system.trading_partners); the trust decision is the registration itself
   * and is audited. Key material is validated as a real Ed25519 public key.
   */
  async register(pool: Pool, tenant: TenantIdentity, input: RegisterTradingPartnerInput, actor: Actor): Promise<TradingPartner> {
    if (input.partnerTenantId === tenant.tenantId) {
      throw new ValidationError('A tenant cannot register itself as a trading partner');
    }
    const publicKey = input.publicKey.trim();
    if (!isValidPublicKeyBase64(publicKey)) {
      throw new ValidationError('publicKey must be a base64 encoded 32-byte Ed25519 public key');
    }
    if (input.keyAlgorithm !== SPTX_SIGNATURE_ALGORITHM) {
      throw new ValidationError(`Unsupported key algorithm ${input.keyAlgorithm}`);
    }
    const fingerprint = fingerprintPublicKey(publicKey);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const dup = await tradingPartnerRepository.findByTenantAndFingerprint(client, input.partnerTenantId, fingerprint);
      if (dup) throw new BusinessError('This partner key is already registered', 'ERR_CT_PARTNER_DUPLICATE_KEY');
      const active = await tradingPartnerRepository.findActiveByTenant(client, input.partnerTenantId);
      if (active) {
        throw new BusinessError(
          `Partner tenant already has an active key (${active.partnerName}). Use key rotation instead.`,
          'ERR_CT_PARTNER_ACTIVE_EXISTS',
        );
      }
      const created = await tradingPartnerRepository.insert(client, {
        partnerTenantId: input.partnerTenantId,
        partnerName: input.partnerName,
        partnerReference: input.partnerReference,
        publicKey,
        keyFingerprint: fingerprint,
        keyVersion: input.keyVersion,
        keyAlgorithm: SPTX_SIGNATURE_ALGORITHM,
        trustStatus: 'ACTIVE',
        allowInbound: input.allowInbound,
        allowOutbound: input.allowOutbound,
        autoCreateProducts: input.autoCreateProducts,
        createdBy: actor.userId,
        approvedBy: actor.userId,
      });
      await transferEventRepository.insert(client, {
        scope: 'PARTNER',
        entityId: created.id,
        eventType: 'PARTNER_REGISTERED',
        toStatus: 'ACTIVE',
        userId: actor.userId,
        userRole: actor.userRole ?? null,
        payload: { partnerTenantId: created.partnerTenantId, fingerprint, keyVersion: created.keyVersion },
      });
      await client.query('COMMIT');
      await auditService.logAction(
        pool,
        {
          entityType: 'SETTINGS',
          entityId: created.id,
          entityNumber: created.partnerReference,
          action: 'CREATE',
          actionDetails: `Trusted trading partner ${created.partnerName} registered (key ${fingerprint.slice(0, 16)}…, v${created.keyVersion})`,
          severity: 'WARNING',
          category: 'SECURITY',
          tags: ['cross-tenant', 'trading-partner', 'trust'],
        },
        auditCtx(actor),
      );
      return created;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  },

  async rotateKey(pool: Pool, id: string, input: { publicKey: string; keyVersion: number; reason: string }, actor: Actor): Promise<TradingPartner> {
    const publicKey = input.publicKey.trim();
    if (!isValidPublicKeyBase64(publicKey)) {
      throw new ValidationError('publicKey must be a base64 encoded 32-byte Ed25519 public key');
    }
    const fingerprint = fingerprintPublicKey(publicKey);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const current = await tradingPartnerRepository.lockById(client, id);
      if (!current) throw new NotFoundError('Trading partner');
      if (current.trustStatus !== 'ACTIVE') {
        throw new BusinessError('Only an ACTIVE partner key can be rotated', 'ERR_CT_PARTNER_STATUS');
      }
      if (input.keyVersion <= current.keyVersion) {
        throw new ValidationError(`New key version must be greater than ${current.keyVersion}`);
      }
      if (fingerprint === current.keyFingerprint) {
        throw new ValidationError('New public key is identical to the current key');
      }
      await tradingPartnerRepository.setStatus(client, current.id, 'REVOKED', { userId: actor.userId, reason: `Rotated: ${input.reason}` });
      const next = await tradingPartnerRepository.insert(client, {
        partnerTenantId: current.partnerTenantId,
        partnerName: current.partnerName,
        partnerReference: current.partnerReference,
        publicKey,
        keyFingerprint: fingerprint,
        keyVersion: input.keyVersion,
        keyAlgorithm: SPTX_SIGNATURE_ALGORITHM,
        trustStatus: 'ACTIVE',
        allowInbound: current.allowInbound,
        allowOutbound: current.allowOutbound,
        autoCreateProducts: current.autoCreateProducts,
        createdBy: actor.userId,
        approvedBy: actor.userId,
      });
      await transferEventRepository.insert(client, {
        scope: 'PARTNER',
        entityId: next.id,
        eventType: 'PARTNER_KEY_ROTATED',
        fromStatus: 'ACTIVE',
        toStatus: 'ACTIVE',
        userId: actor.userId,
        userRole: actor.userRole ?? null,
        payload: { previousPartnerRecordId: current.id, previousFingerprint: current.keyFingerprint, fingerprint, keyVersion: next.keyVersion, reason: input.reason },
      });
      await client.query('COMMIT');
      await auditService.logAction(
        pool,
        {
          entityType: 'SETTINGS',
          entityId: next.id,
          entityNumber: next.partnerReference,
          action: 'UPDATE',
          actionDetails: `Trading partner ${next.partnerName} key rotated to v${next.keyVersion}. Reason: ${input.reason}`,
          severity: 'WARNING',
          category: 'SECURITY',
          tags: ['cross-tenant', 'trading-partner', 'key-rotation'],
        },
        auditCtx(actor),
      );
      return next;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  },

  async revoke(pool: Pool, id: string, reason: string, actor: Actor): Promise<TradingPartner> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const current = await tradingPartnerRepository.lockById(client, id);
      if (!current) throw new NotFoundError('Trading partner');
      if (current.trustStatus === 'REVOKED') {
        throw new BusinessError('Partner key is already revoked', 'ERR_CT_PARTNER_STATUS');
      }
      const updated = await tradingPartnerRepository.setStatus(client, id, 'REVOKED', { userId: actor.userId, reason });
      await transferEventRepository.insert(client, {
        scope: 'PARTNER',
        entityId: id,
        eventType: 'PARTNER_REVOKED',
        fromStatus: current.trustStatus,
        toStatus: 'REVOKED',
        userId: actor.userId,
        userRole: actor.userRole ?? null,
        payload: { reason },
      });
      await client.query('COMMIT');
      await auditService.logAction(
        pool,
        {
          entityType: 'SETTINGS',
          entityId: id,
          entityNumber: updated.partnerReference,
          action: 'STATUS_CHANGE',
          actionDetails: `Trading partner ${updated.partnerName} revoked. Reason: ${reason}`,
          severity: 'CRITICAL',
          category: 'SECURITY',
          tags: ['cross-tenant', 'trading-partner', 'revoke'],
        },
        auditCtx(actor),
      );
      return updated;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  },

  async update(pool: Pool, id: string, patch: { partnerName?: string; allowInbound?: boolean; allowOutbound?: boolean; autoCreateProducts?: boolean }, actor: Actor): Promise<TradingPartner> {
    const current = await tradingPartnerRepository.getById(pool, id);
    if (!current) throw new NotFoundError('Trading partner');
    const updated = await tradingPartnerRepository.updateFlags(pool, id, patch);
    await transferEventRepository.insert(pool, {
      scope: 'PARTNER',
      entityId: id,
      eventType: 'PARTNER_UPDATED',
      userId: actor.userId,
      userRole: actor.userRole ?? null,
      payload: { patch },
    });
    await auditService.logAction(
      pool,
      {
        entityType: 'SETTINGS',
        entityId: id,
        entityNumber: updated.partnerReference,
        action: 'UPDATE',
        actionDetails: `Trading partner ${updated.partnerName} settings updated`,
        oldValues: { allowInbound: current.allowInbound, allowOutbound: current.allowOutbound, autoCreateProducts: current.autoCreateProducts, partnerName: current.partnerName },
        newValues: { allowInbound: updated.allowInbound, allowOutbound: updated.allowOutbound, autoCreateProducts: updated.autoCreateProducts, partnerName: updated.partnerName },
        severity: 'INFO',
        category: 'CONFIGURATION',
        tags: ['cross-tenant', 'trading-partner'],
      },
      auditCtx(actor),
    );
    return updated;
  },

  // ----- Policy -------------------------------------------------------------

  async getProductCreatePolicy(pool: Pool | PoolClient): Promise<ProductCreatePolicy> {
    const v = await crossTenantSettingsRepository.getProductCreatePolicy(pool);
    return (PRODUCT_CREATE_POLICIES as readonly string[]).includes(v) ? (v as ProductCreatePolicy) : 'MANAGER_APPROVAL';
  },

  async setProductCreatePolicy(pool: Pool, policy: string, actor: Actor): Promise<ProductCreatePolicy> {
    if (!(PRODUCT_CREATE_POLICIES as readonly string[]).includes(policy)) {
      throw new ValidationError(`Invalid policy. Allowed: ${PRODUCT_CREATE_POLICIES.join(', ')}`);
    }
    const before = await tradingPartnerService.getProductCreatePolicy(pool);
    await crossTenantSettingsRepository.setProductCreatePolicy(pool, policy, actor.userId);
    await auditService.logAction(
      pool,
      {
        entityType: 'SETTINGS',
        action: 'UPDATE',
        actionDetails: `Cross-tenant product creation policy changed ${before} → ${policy}`,
        oldValues: { crossTenantProductCreatePolicy: before },
        newValues: { crossTenantProductCreatePolicy: policy },
        severity: 'WARNING',
        category: 'CONFIGURATION',
        tags: ['cross-tenant', 'policy'],
      },
      auditCtx(actor),
    );
    return policy as ProductCreatePolicy;
  },
};

async function createKeyInTx(client: PoolClient, tenant: TenantIdentity, actor: Actor | null, mode: 'INITIAL' | 'ROTATION', reason?: string): Promise<SigningKeyRow> {
  const version = await signingKeyRepository.nextVersion(client);
  const generated = generateSigningKey();
  const keyId = `${tenant.tenantSlug}-k${version}-${generated.fingerprint.slice(0, 8)}`;
  const row = await signingKeyRepository.insert(client, {
    keyId,
    algorithm: generated.algorithm,
    publicKey: generated.publicKey,
    fingerprint: generated.fingerprint,
    privateKeyEncrypted: generated.privateKeyEncrypted,
    encryptionScheme: generated.encryptionScheme,
    version,
    createdBy: actor?.userId ?? null,
  });
  await transferEventRepository.insert(client, {
    scope: 'KEY',
    entityId: row.id,
    eventType: mode === 'INITIAL' ? 'SIGNING_KEY_CREATED' : 'SIGNING_KEY_ROTATED',
    toStatus: 'ACTIVE',
    userId: actor?.userId ?? null,
    userRole: actor?.userRole ?? null,
    payload: { keyId, fingerprint: generated.fingerprint, version, reason: reason ?? null },
  });
  return row;
}
