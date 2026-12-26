import type { Pool } from 'pg';
import logger from '../../utils/logger.js';
import { pool as globalPool } from '../../db/pool.js';
import { connectionManager, type TenantPoolConfig } from '../../db/connectionManager.js';
import { DocumentIntelligenceService } from './documentIntelligenceService.js';

export type DocIntelligenceJobPayload =
  | {
      kind?: 'extract';
      documentId: string;
      userId?: string;
      tenantPoolConfig?: TenantPoolConfig;
    }
  | {
      kind: 'retention-purge';
      /** Administrator who started the run (recorded on every purge). */
      userId: string;
      limit: number;
      tenantPoolConfig?: TenantPoolConfig;
    };

/**
 * Bull processor for document_intelligence queue.
 * Extraction retries are safe: idempotent and never posts business transactions.
 * Retention purge retries are safe: every document is re-checked and claimed atomically;
 * an interrupted purge resumes its own claim.
 */
export async function processDocumentIntelligenceJob(
  payload: DocIntelligenceJobPayload,
  fallbackPool?: Pool,
): Promise<unknown> {
  const dbPool = payload?.tenantPoolConfig
    ? connectionManager.getPool(payload.tenantPoolConfig)
    : fallbackPool || globalPool;
  const service = new DocumentIntelligenceService(dbPool);

  if (payload?.kind === 'retention-purge') {
    if (!payload.userId) throw new Error('retention-purge job missing userId');
    logger.info('DocInt retention purge job start', { tenant: payload.tenantPoolConfig?.slug ?? 'default' });
    const report = await service.runRetentionPurge({ dryRun: false, limit: payload.limit, by: payload.userId });
    logger.info('DocInt retention purge job complete', {
      tenant: payload.tenantPoolConfig?.slug ?? 'default',
      examined: report.examined,
      purged: report.purged,
      blocked: report.blocked,
      skipped: report.skipped,
      failed: report.failed,
    });
    if (report.failed > 0) {
      throw new Error(`Retention purge: ${report.failed} document(s) failed — job will retry`);
    }
    return report;
  }

  if (!payload?.documentId) {
    throw new Error('document_intelligence job missing documentId');
  }
  logger.info('DocInt extraction job start', { documentId: payload.documentId });
  await service.processExtraction(payload.documentId, undefined, { firstRunOnly: true });
  logger.info('DocInt extraction job complete', { documentId: payload.documentId });
  return undefined;
}
