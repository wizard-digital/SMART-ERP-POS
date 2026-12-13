import type { Pool } from 'pg';
import logger from '../../utils/logger.js';
import { pool as globalPool } from '../../db/pool.js';
import { connectionManager, type TenantPoolConfig } from '../../db/connectionManager.js';
import { DocumentIntelligenceService } from './documentIntelligenceService.js';

export type DocIntelligenceJobPayload = {
  documentId: string;
  userId?: string;
  tenantPoolConfig?: TenantPoolConfig;
};

/**
 * Bull processor for document_intelligence queue.
 * Retries are safe: extraction is idempotent and never posts business transactions.
 */
export async function processDocumentIntelligenceJob(
  payload: DocIntelligenceJobPayload,
  fallbackPool?: Pool,
): Promise<void> {
  if (!payload?.documentId) {
    throw new Error('document_intelligence job missing documentId');
  }
  const dbPool = payload.tenantPoolConfig
    ? connectionManager.getPool(payload.tenantPoolConfig)
    : fallbackPool || globalPool;
  const service = new DocumentIntelligenceService(dbPool);
  logger.info('DocInt extraction job start', { documentId: payload.documentId });
  await service.processExtraction(payload.documentId);
  logger.info('DocInt extraction job complete', { documentId: payload.documentId });
}
