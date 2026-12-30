/**
 * Import Worker - Background CSV processing via Bull queue
 *
 * ARCHITECTURE: Worker process — registered with Bull queue system.
 * Streams CSV files line-by-line to keep memory below 20MB even for 100MB files.
 *
 * Processing flow:
 * 1. Count total rows (quick stream pass)
 * 2. Stream CSV rows, map columns, validate with Zod
 * 3. Accumulate valid rows into chunks of CHUNK_SIZE
 * 4. Each chunk gets its own BEGIN/COMMIT transaction
 * 5. Errors are batch-logged to import_job_errors
 * 6. Job progress updated after each chunk
 */

import { createReadStream } from 'fs';
import { stat } from 'fs/promises';
import { parse } from 'csv-parse';
import { Transform, type TransformCallback } from 'stream';
import { pipeline } from 'stream/promises';
import logger from '../../utils/logger.js';
import { pool as globalPool } from '../../db/pool.js';
import { connectionManager, type TenantPoolConfig } from '../../db/connectionManager.js';
import type pg from 'pg';
import { UnitOfWork } from '../../db/unitOfWork.js';
import * as importRepo from './importRepository.js';
import { cleanupJobFile } from './importService.js';
import { ProductImportSchema } from '../../../../shared/zod/product.js';
import { CreateCustomerSchema } from '../../../../shared/zod/customer.js';
import { CreateSupplierSchema } from '../../../../shared/zod/supplier.js';
import { Money } from '../../utils/money.js';
import {
  getFieldMapForEntity,
  type ImportEntityType,
  type DuplicateStrategy,
  type ImportErrorType,
} from '../../../../shared/zod/importSchemas.js';
import type { ZodSchema } from 'zod';
import * as productService from '../products/productService.js';
import { goodsReceiptService } from '../goods-receipts/goodsReceiptService.js';
import {
  loadOpeningProductStates,
  planOpeningStockItem,
  type OpeningProductState,
  type OpeningStockItem,
} from '../goods-receipts/openingStockPlan.js';
import { getBusinessDate } from '../../utils/dateRange.js';
import { ProductImportTracker, validateProductStockFields } from './productImportRows.js';
import { createStoreStockImport, previewStoreStockItem } from './storeStockImportService.js';
import { storeStockBatchNumber, type StoreStockItem } from './storeStockPlan.js';

function isProductImport(entityType: ImportEntityType): boolean {
  return entityType === 'PRODUCT' || entityType === 'STORE_STOCK';
}

// ── Tuning Constants ──────────────────────────────────────
// Entity-aware chunk sizes balance throughput vs PostgreSQL's 65,535 parameter limit.
// Products: 19 fields × 500 = 9,500 params. Customers: 5 × 1,000 = 5,000. Suppliers: 10 × 500 = 5,000.
function getChunkSize(entityType: ImportEntityType): number {
  switch (entityType) {
    case 'PRODUCT':
    case 'STORE_STOCK':
      return 500;
    case 'CUSTOMER':
      return 1000;
    case 'SUPPLIER':
      return 500;
  }
}

// Max pending errors before forced flush (5 params each → 2,000 × 5 = 10,000, safe under 65,535)
const ERROR_FLUSH_THRESHOLD = 2000;

// Minimum rows between progress DB updates (prevents 0% UI when many rows fail sequentially)
const PROGRESS_UPDATE_INTERVAL = 500;

// ── Types ─────────────────────────────────────────────────

interface ImportJobPayload {
  jobId: string;
  entityType: ImportEntityType;
  duplicateStrategy: DuplicateStrategy;
  filePath: string;
  userId: string;
  targetStoreLocationId?: string | null;
  // Tenant context for multi-tenant pool resolution
  tenantPoolConfig?: TenantPoolConfig;
}

interface PendingError {
  importJobId: string;
  rowNumber: number;
  rawData: Record<string, string> | null;
  errorMessage: string;
  errorType: ImportErrorType;
}

interface ChunkResult {
  inserted: number;
  skipped: number;
  failed: number;
  glWarnings: number;
}

// ── Entry Point ───────────────────────────────────────────

/**
 * Process a CSV import job. Called by the Bull queue worker.
 */
export async function processImportJob(payload: ImportJobPayload): Promise<void> {
  const { jobId, entityType, duplicateStrategy, filePath, tenantPoolConfig } = payload;
  const dbPool = tenantPoolConfig ? connectionManager.getPool(tenantPoolConfig) : globalPool;
  const log = logger.child({ module: 'importWorker', jobId, entityType });
  const storedJob = await importRepo.findJobById(jobId, dbPool);
  if (storedJob?.targetStoreLocationId) payload.targetStoreLocationId = storedJob.targetStoreLocationId;

  log.info('Starting CSV import job', { filePath, duplicateStrategy });

  try {
    // Verify file exists
    await stat(filePath);
  } catch {
    log.error('Import file not found', { filePath });
    await importRepo.completeImportJob(jobId, 'FAILED', `File not found: ${filePath}`, dbPool);
    return;
  }

  // Count total rows in a quick pass (stream, no memory load)
  const scan = await scanCsv(filePath, entityType);
  const totalRows = scan.totalRows;
  if (totalRows === 0) {
    log.warn('CSV file is empty or has only headers');
    // For empty files, still guard the status transition
    const started = await importRepo.markJobProcessing(jobId, 0, dbPool);
    if (!started) {
      log.warn('Job was cancelled before processing empty file');
      return;
    }
    await importRepo.completeImportJob(jobId, 'COMPLETED', 'File was empty', dbPool);
    return;
  }

  // Atomically transition PENDING → PROCESSING (guards against cancelled jobs or duplicate workers)
  const didStart = await importRepo.markJobProcessing(jobId, totalRows, dbPool);
  if (!didStart) {
    log.warn('Job was cancelled or already picked up — aborting');
    return;
  }

  // Get the Zod schema and field map for this entity type
  const schema = getZodSchema(entityType);
  const fieldMap = getFieldMapForEntity(entityType);
  const chunkSize = getChunkSize(entityType);

  log.info('Processing parameters', { totalRows, chunkSize, duplicateStrategy });

  // Track progress across all chunks
  const progress = {
    rowsProcessed: 0,
    rowsImported: 0,
    rowsSkipped: 0,
    rowsFailed: 0,
  };

  // Accumulator for chunk-based processing
  let chunkBuffer: Record<string, unknown>[] = [];
  let chunkRowNumbers: number[] = [];
  let pendingErrors: PendingError[] = [];
  let lastProgressUpdateAt = 0;

  // In-file duplicate detection (e.g., two rows with same SKU)
  const seenKeys = new Set<string>();
  const productTracker = new ProductImportTracker(scan.repeatedSkus);
  const productContext: ProductChunkContext = {
    tracker: productTracker,
    trackExpiryBlank: new Set<number>(),
  };

  const rejectRow = async (
    rowNumber: number,
    rawData: Record<string, string>,
    errorMessage: string,
    errorType: ImportErrorType,
  ) => {
    pendingErrors.push({ importJobId: jobId, rowNumber, rawData, errorMessage, errorType });
    progress.rowsProcessed++;
    progress.rowsFailed++;
    if (pendingErrors.length >= ERROR_FLUSH_THRESHOLD) {
      await importRepo.logImportErrors(pendingErrors, dbPool);
      pendingErrors = [];
    }
    if (progress.rowsProcessed - lastProgressUpdateAt >= PROGRESS_UPDATE_INTERVAL) {
      await importRepo.updateImportProgress(jobId, progress, dbPool);
      lastProgressUpdateAt = progress.rowsProcessed;
    }
  };

  // GL posting warning accumulator (stock imported but GL entry failed)
  let totalGlWarnings = 0;

  let currentRow = 0;

  // ── Streaming transform that validates + buffers rows ──
  const validatingTransform = new Transform({
    objectMode: true,
    async transform(
      infoRecord: {
        record: Record<string, string>;
        info: { index: number; columns: { name: string }[]; error?: unknown };
      },
      _encoding: string,
      callback: TransformCallback
    ) {
      currentRow++;
      const rowNum = currentRow; // 1-based CSV data row (after header)
      const record = infoRecord.record;
      const recordInfo = infoRecord.info;

      try {
        // Detect rows with more fields than headers — indicates unquoted commas
        // inside values (e.g., "4,000" without quotes). These silently truncate
        // numeric values so we must reject them with a clear message.
        if (recordInfo.index > recordInfo.columns.length) {
          pendingErrors.push({
            importJobId: jobId,
            rowNumber: rowNum,
            rawData: record,
            errorMessage:
              `Row has ${recordInfo.index} fields but header has ${recordInfo.columns.length} columns. ` +
              'Values containing commas (e.g., "1,000") must be quoted in CSV files.',
            errorType: 'VALIDATION',
          });
          progress.rowsProcessed++;
          progress.rowsFailed++;

          if (pendingErrors.length >= ERROR_FLUSH_THRESHOLD) {
            await importRepo.logImportErrors(pendingErrors, dbPool);
            pendingErrors = [];
          }
          if (progress.rowsProcessed - lastProgressUpdateAt >= PROGRESS_UPDATE_INTERVAL) {
            await importRepo.updateImportProgress(jobId, progress, dbPool);
            lastProgressUpdateAt = progress.rowsProcessed;
          }
          callback();
          return;
        }

        // Map CSV columns to entity fields
        const mapped = mapCsvRow(record, fieldMap, entityType, scan.dateOrder);

        // In-file duplicate detection (products are checked per batch after validation)
        const dedupeKey = getDedupeKey(mapped, entityType);
        if (!isProductImport(entityType)) {
          if (dedupeKey && seenKeys.has(dedupeKey)) {
            await rejectRow(rowNum, record, `Duplicate row in CSV: ${dedupeKey}`, 'DUPLICATE');
            callback();
            return;
          }
          if (dedupeKey) seenKeys.add(dedupeKey);
        }

        // Apply product-specific import defaults (UOM, selling price markup)
        let rawProduct: Record<string, unknown> = {};
        if (isProductImport(entityType)) {
          if (mapped.expiryDate && mapped.trackExpiry === undefined) mapped.trackExpiry = true;
          if (mapped.expiryDate && mapped.trackExpiry === false) {
            await rejectRow(
              rowNum,
              record,
              'Expiry Date is filled but Track Expiry is false. Set Track Expiry to true or clear Expiry Date.',
              'VALIDATION',
            );
            callback();
            return;
          }
          rawProduct = { ...mapped };
          applyProductImportDefaults(mapped);
        }

        // Validate with Zod
        const parseResult = schema.safeParse(mapped);
        if (!parseResult.success) {
          const errorMsg = parseResult.error.issues
            .map((i) => `${i.path.join('.')}: ${i.message}`)
            .join('; ');
          await rejectRow(rowNum, record, errorMsg, 'VALIDATION');
          callback();
          return;
        }

        if (isProductImport(entityType)) {
          const stockError = validateProductStockFields(parseResult.data as Record<string, unknown>);
          if (stockError) {
            await rejectRow(rowNum, record, stockError, 'VALIDATION');
            callback();
            return;
          }
          const check = productTracker.accept(rawProduct, rowNum);
          if (!check.ok) {
            await rejectRow(rowNum, record, check.message, check.type);
            callback();
            return;
          }
          if (rawProduct.trackExpiry === undefined) productContext.trackExpiryBlank.add(rowNum);
        }

        // Add to chunk buffer
        chunkBuffer.push(parseResult.data as Record<string, unknown>);
        chunkRowNumbers.push(rowNum);

        // Flush chunk when full
        if (chunkBuffer.length >= chunkSize) {
          const result = await flushChunk(
            chunkBuffer,
            chunkRowNumbers,
            entityType,
            duplicateStrategy,
            jobId,
            pendingErrors,
            dbPool,
            payload.userId,
            productContext,
            payload.targetStoreLocationId ?? null,
          );
          progress.rowsProcessed += chunkBuffer.length;
          progress.rowsImported += result.inserted;
          progress.rowsSkipped += result.skipped;
          progress.rowsFailed += result.failed;
          totalGlWarnings += result.glWarnings;

          // Flush pending errors
          if (pendingErrors.length > 0) {
            await importRepo.logImportErrors(pendingErrors, dbPool);
            pendingErrors = [];
          }

          // Update job progress
          await importRepo.updateImportProgress(jobId, progress, dbPool);
          lastProgressUpdateAt = progress.rowsProcessed;

          chunkBuffer = [];
          chunkRowNumbers = [];
        }

        callback();
      } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : String(error);
        log.error('Error processing row', { rowNum, error: msg });
        pendingErrors.push({
          importJobId: jobId,
          rowNumber: rowNum,
          rawData: record,
          errorMessage: msg,
          errorType: 'DATABASE',
        });
        progress.rowsProcessed++;
        progress.rowsFailed++;

        // Safety valve: flush errors when buffer gets large
        if (pendingErrors.length >= ERROR_FLUSH_THRESHOLD) {
          await importRepo.logImportErrors(pendingErrors, dbPool);
          pendingErrors = [];
        }

        callback();
      }
    },
  });

  try {
    // Stream the CSV file through the parser → validating transform
    const parser = parse({
      columns: true, // Use first row as header keys
      skip_empty_lines: true,
      trim: true,
      relax_column_count: true,
      bom: true, // Strip UTF-8 BOM from Excel-exported files
      cast: false, // Keep all values as strings; Zod handles coercion
      info: true, // Attach record info so we can detect extra columns
    });

    await pipeline(
      createReadStream(filePath, { highWaterMark: 64 * 1024 }), // 64KB read chunks
      parser,
      validatingTransform
    );

    // Flush remaining rows in the last partial chunk
    if (chunkBuffer.length > 0) {
      const result = await flushChunk(
        chunkBuffer,
        chunkRowNumbers,
        entityType,
        duplicateStrategy,
        jobId,
        pendingErrors,
        dbPool,
            payload.userId,
            productContext,
            payload.targetStoreLocationId ?? null,
      );
      progress.rowsProcessed += chunkBuffer.length;
      progress.rowsImported += result.inserted;
      progress.rowsSkipped += result.skipped;
      progress.rowsFailed += result.failed;
      totalGlWarnings += result.glWarnings;
    }

    // Flush remaining errors
    if (pendingErrors.length > 0) {
      await importRepo.logImportErrors(pendingErrors, dbPool);
    }

    // Final progress update
    await importRepo.updateImportProgress(jobId, progress, dbPool);

    // ── Post-import inventory consistency check ──────────────
    // Detect product↔batch quantity mismatches early (before reconciliation report)
    if (isProductImport(entityType) && progress.rowsImported > 0) {
      try {
        const driftCheck = await dbPool.query(`
          SELECT p.id, p.sku, p.name,
                 COALESCE(pi.quantity_on_hand, 0) AS product_qty,
                 COALESCE(b.batch_qty, 0) AS batch_qty,
                 COALESCE(pi.quantity_on_hand, 0) - COALESCE(b.batch_qty, 0) AS drift
          FROM products p
          LEFT JOIN product_inventory pi ON pi.product_id = p.id
          LEFT JOIN (
            SELECT product_id, SUM(remaining_quantity) AS batch_qty
            FROM inventory_batches
            WHERE remaining_quantity > 0
            GROUP BY product_id
          ) b ON b.product_id = p.id
          WHERE COALESCE(pi.quantity_on_hand, 0) > 0
            AND ABS(COALESCE(pi.quantity_on_hand, 0) - COALESCE(b.batch_qty, 0)) > 0.001
          LIMIT 20
        `);
        if (driftCheck.rows.length > 0) {
          log.warn('Post-import: product↔batch quantity drift detected', {
            driftCount: driftCheck.rows.length,
            examples: driftCheck.rows.slice(0, 5).map((r) => ({
              sku: r.sku,
              productQty: Number(r.product_qty),
              batchQty: Number(r.batch_qty),
              drift: Number(r.drift),
            })),
          });
        } else {
          log.info('Post-import: product↔batch quantities are consistent');
        }
      } catch {
        // Non-fatal — don't fail the import over a verification query
      }
    }

    // Build error summary for the job (surfaces GL warnings to the user)
    const summaryParts: string[] = [];
    if (progress.rowsFailed > 0) {
      summaryParts.push(`${progress.rowsFailed} rows failed`);
    }
    if (totalGlWarnings > 0) {
      summaryParts.push(
        `${totalGlWarnings} GL entries failed to post (stock imported but accounting incomplete)`
      );
    }
    if (isProductImport(entityType)) {
      summaryParts.push(...productTracker.lookAlikeWarnings());
    }
    const errorSummary = summaryParts.length > 0 ? summaryParts.join('; ') : undefined;

    const nothingImported =
      progress.rowsFailed > 0 && progress.rowsImported === 0 && progress.rowsSkipped === 0;
    if (nothingImported) {
      // Keep the file so the job can be retried once the cause is fixed.
      await importRepo.completeImportJob(jobId, 'FAILED', `No rows were imported; ${errorSummary}`, dbPool);
      log.warn('Import job failed: no rows imported', { rowsTotal: totalRows, ...progress });
      return;
    }

    await importRepo.completeImportJob(jobId, 'COMPLETED', errorSummary, dbPool);

    log.info('Import job completed', {
      rowsTotal: totalRows,
      ...progress,
      totalGlWarnings,
    });

    // Clean up uploaded file after successful completion
    await cleanupJobFile(jobId, dbPool).catch(() => { });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    log.error('Import job failed', { error: msg });

    // Any rows left in the buffer were validated but never flushed — count as failed
    if (chunkBuffer.length > 0) {
      for (let i = 0; i < chunkBuffer.length; i++) {
        pendingErrors.push({
          importJobId: jobId,
          rowNumber: chunkRowNumbers[i],
          rawData: chunkBuffer[i] as unknown as Record<string, string>,
          errorMessage: `Import aborted before row could be inserted: ${msg}`,
          errorType: 'DATABASE',
        });
      }
      progress.rowsProcessed += chunkBuffer.length;
      progress.rowsFailed += chunkBuffer.length;
    }

    // Flush any pending errors before marking failed
    if (pendingErrors.length > 0) {
      await importRepo.logImportErrors(pendingErrors, dbPool).catch(() => { });
    }
    await importRepo.updateImportProgress(jobId, progress, dbPool).catch(() => { });
    await importRepo.completeImportJob(jobId, 'FAILED', msg, dbPool);

    // Note: NOT cleaning up file on failure to allow retry
  }
}

// ── Chunk Flusher ─────────────────────────────────────────

/**
 * Insert a chunk of validated rows inside a single transaction.
 * If FAIL strategy and duplicates exist, the entire chunk is rejected.
 */
async function flushChunk(
  rows: Record<string, unknown>[],
  rowNumbers: number[],
  entityType: ImportEntityType,
  duplicateStrategy: DuplicateStrategy,
  jobId: string,
  pendingErrors: PendingError[],
  dbPool: pg.Pool,
  userId?: string,
  productContext?: ProductChunkContext,
  targetStoreLocationId?: string | null,
): Promise<ChunkResult> {
  let failedCount = 0;

  try {
    // PRODUCT: master data and opening stock commit together
    if (entityType === 'PRODUCT' && productContext) {
      return await flushProductChunk(rows, rowNumbers, duplicateStrategy, jobId, pendingErrors, dbPool, userId, productContext);
    }
    if (entityType === 'STORE_STOCK' && productContext) {
      return await flushStoreStockChunk(
        rows,
        rowNumbers,
        jobId,
        pendingErrors,
        dbPool,
        userId,
        productContext,
        targetStoreLocationId ?? null,
      );
    }

    // For FAIL strategy, pre-check for DB-level duplicates
    if (duplicateStrategy === 'FAIL') {
      const existingDups = await checkExistingDuplicates(rows, entityType, dbPool);
      if (existingDups.size > 0) {
        // Separate duplicates from non-duplicates in a single pass
        const nonDupRows: Record<string, unknown>[] = [];
        const nonDupRowNums: number[] = [];

        for (let i = 0; i < rows.length; i++) {
          const key = getDedupeKey(rows[i], entityType);
          if (key && existingDups.has(key)) {
            pendingErrors.push({
              importJobId: jobId,
              rowNumber: rowNumbers[i],
              rawData: rows[i] as unknown as Record<string, string>,
              errorMessage: `Duplicate: ${key} already exists in database`,
              errorType: 'DUPLICATE',
            });
            failedCount++;
          } else {
            nonDupRows.push(rows[i]);
            nonDupRowNums.push(rowNumbers[i]);
          }
        }

        if (nonDupRows.length === 0) {
          return { inserted: 0, skipped: 0, failed: failedCount, glWarnings: 0 };
        }
        rows = nonDupRows;
        rowNumbers = nonDupRowNums;
      }
    }

    // ── CUSTOMER / SUPPLIER: Direct repository pattern (no inventory involved) ──
    const result = await UnitOfWork.run(dbPool, async (client) => {
      await client.query("SET LOCAL statement_timeout = '60000'");

      switch (entityType) {
        case 'CUSTOMER':
          return importRepo.bulkInsertCustomers(
            client,
            rows as Parameters<typeof importRepo.bulkInsertCustomers>[1],
            duplicateStrategy
          );
        case 'SUPPLIER':
          return importRepo.bulkInsertSuppliers(
            client,
            rows as Parameters<typeof importRepo.bulkInsertSuppliers>[1],
            duplicateStrategy
          );
        default:
          throw new Error(`Unknown entity type: ${entityType}`);
      }
    });

    return { ...result, failed: failedCount, glWarnings: 0 };
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    logger.error('Chunk insert failed', { entityType, chunkSize: rows.length, error: msg });

    // Log each row in the failed chunk as a DATABASE error
    for (let i = 0; i < rows.length; i++) {
      pendingErrors.push({
        importJobId: jobId,
        rowNumber: rowNumbers[i],
        rawData: rows[i] as unknown as Record<string, string>,
        errorMessage: `Chunk failed: ${msg}`,
        errorType: 'DATABASE',
      });
    }
    return { inserted: 0, skipped: 0, failed: rows.length + failedCount, glWarnings: 0 };
  }
}

interface ProductChunkContext {
  tracker: ProductImportTracker;
  trackExpiryBlank: Set<number>;
}

type ProductRow = Record<string, unknown>;

function skuKeyOf(row: ProductRow): string {
  return String(row.sku).toLowerCase();
}

function toOpeningItem(row: ProductRow, productId: string, ctx: ProductChunkContext): OpeningStockItem {
  return {
    productId,
    productName: String(row.name),
    sku: String(row.sku),
    quantity: row.quantityOnHand as number,
    costPrice: (row.costPrice as number) ?? 0,
    batchNumber: row.batchNumber as string | undefined,
    expiryDate: (row.expiryDate as string) || null,
    multiBatch: ctx.tracker.isMultiBatch(skuKeyOf(row)),
  };
}

/**
 * Product master data and opening stock for one chunk, committed together.
 * Rows that cannot be stocked are rejected one by one before anything is written.
 */
async function flushProductChunk(
  rows: ProductRow[],
  rowNumbers: number[],
  duplicateStrategy: DuplicateStrategy,
  jobId: string,
  pendingErrors: PendingError[],
  dbPool: pg.Pool,
  userId: string | undefined,
  ctx: ProductChunkContext,
): Promise<ChunkResult> {
  const rejected: PendingError[] = [];
  const businessDate = getBusinessDate();

  const outcome = await UnitOfWork.run(dbPool, async (client) => {
    await client.query("SET LOCAL statement_timeout = '60000'");
    // Serialise concurrent product imports so the checks below stay true until commit.
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('product_number_seq'))`);

    const skuKeys = [...new Set(rows.map(skuKeyOf))];
    const existingRes = await client.query<{ id: string; sku: string }>(
      `SELECT id, sku FROM products WHERE LOWER(sku) = ANY($1::text[])`,
      [skuKeys],
    );
    const existingBySku = new Map(existingRes.rows.map((r) => [r.sku.toLowerCase(), r]));
    const states = await loadOpeningProductStates(client, existingRes.rows.map((r) => r.id));

    const accepted: Array<{ row: ProductRow; rowNumber: number; batchKey?: string }> = [];
    const masters = new Map<string, ProductRow>();
    const plannedBatches = new Set<string>();

    for (let i = 0; i < rows.length; i++) {
      const row = { ...rows[i] };
      const rowNumber = rowNumbers[i];
      const key = skuKeyOf(row);
      const existing = existingBySku.get(key);
      const existingState = existing ? states.get(existing.id) : undefined;
      const committedId = ctx.tracker.committed.get(key);
      const master = masters.get(key);

      if (existing) row.sku = existing.sku;
      if (ctx.trackExpiryBlank.has(rowNumber) && existingState) {
        row.trackExpiry = existingState.trackExpiry;
      }

      const reject = (message: string, type: ImportErrorType = 'VALIDATION') => {
        rejected.push({
          importJobId: jobId,
          rowNumber,
          rawData: rows[i] as unknown as Record<string, string>,
          errorMessage: message,
          errorType: type,
        });
      };

      if (duplicateStrategy === 'FAIL' && existing && !committedId) {
        reject(`Duplicate: ${key} already exists in database`, 'DUPLICATE');
        continue;
      }

      const qty = typeof row.quantityOnHand === 'number' ? row.quantityOnHand : 0;
      let batchKey: string | undefined;
      if (qty > 0) {
        const writesMaster = !committedId && (!existing || duplicateStrategy === 'UPDATE');
        const trackExpiry = writesMaster
          ? Boolean((master ?? row).trackExpiry)
          : Boolean(existingState?.trackExpiry);
        if (!trackExpiry && row.expiryDate) {
          reject(`${row.sku} does not track expiry. Use the Update option or enable expiry tracking on the product to import its Expiry Date.`);
          continue;
        }
        const state: OpeningProductState = {
          trackExpiry,
          productType: existingState?.productType,
          batches: existingState?.batches ?? [],
          hasOperationalHistory: existingState?.hasOperationalHistory ?? false,
        };
        const decision = planOpeningStockItem(
          toOpeningItem(row, existing?.id ?? '', ctx),
          state,
          duplicateStrategy,
          businessDate,
        );
        if (decision.kind === 'reject') {
          reject(decision.reason);
          continue;
        }
        batchKey = decision.batchNumber;
        const plannedKey = `${key}|${batchKey}`;
        if (plannedBatches.has(plannedKey)) {
          reject(`Batch ${batchKey} for ${row.sku} is listed more than once`, 'DUPLICATE');
          continue;
        }
        plannedBatches.add(plannedKey);
      }

      if (!committedId && !master) masters.set(key, row);
      accepted.push({ row, rowNumber, batchKey });
    }

    const masterRows = [...masters.values()];
    const productResult = await productService.bulkImportProducts(
      client,
      masterRows as unknown as Parameters<typeof productService.bulkImportProducts>[1],
      duplicateStrategy,
    );

    const productIds = new Map<string, string>(productResult.skuToProductId);
    for (const key of skuKeys) {
      const committedId = ctx.tracker.committed.get(key);
      if (committedId) productIds.set(key, committedId);
    }

    const inventoryItems: OpeningStockItem[] = [];
    for (const { row, batchKey } of accepted) {
      const productId = productIds.get(skuKeyOf(row));
      if (!productId) throw new Error(`Product ${row.sku} was not created`);
      if (batchKey) inventoryItems.push(toOpeningItem(row, productId, ctx));
    }

    const grnResult = await goodsReceiptService.createOpeningBalanceGRN(
      dbPool,
      inventoryItems,
      userId || jobId, // Use authenticated userId; fall back to jobId only if unavailable
      duplicateStrategy,
      client,
    );

    let inserted = 0;
    let skipped = 0;
    for (const { row, batchKey } of accepted) {
      const key = skuKeyOf(row);
      const productId = productIds.get(key)!;
      const stockPosted = batchKey !== undefined && grnResult.postedBatches.has(`${productId}|${batchKey}`);
      const masterWritten =
        masters.get(key) === row && (!existingBySku.has(key) || duplicateStrategy === 'UPDATE');
      if (stockPosted || masterWritten) inserted++;
      else skipped++;
    }

    return { inserted, skipped, productIds, warnings: grnResult.warnings };
  });

  for (const [key, id] of outcome.productIds) {
    if (ctx.tracker.isMultiBatch(key)) ctx.tracker.committed.set(key, id);
  }
  for (const n of rowNumbers) ctx.trackExpiryBlank.delete(n);
  pendingErrors.push(...rejected);
  for (const warn of outcome.warnings) {
    pendingErrors.push({
      importJobId: jobId,
      rowNumber: 0,
      rawData: null,
      errorMessage: warn,
      errorType: 'DATABASE',
    });
  }

  return {
    inserted: outcome.inserted,
    skipped: outcome.skipped,
    failed: rejected.length,
    glWarnings: outcome.warnings.length,
  };
}

async function flushStoreStockChunk(
  rows: ProductRow[],
  rowNumbers: number[],
  jobId: string,
  pendingErrors: PendingError[],
  dbPool: pg.Pool,
  userId: string | undefined,
  ctx: ProductChunkContext,
  targetStoreLocationId: string | null,
): Promise<ChunkResult> {
  const rejected: PendingError[] = [];

  const outcome = await UnitOfWork.run(dbPool, async (client) => {
    await client.query("SET LOCAL statement_timeout = '60000'");
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('product_number_seq'))`);

    const skuKeys = [...new Set(rows.map(skuKeyOf))];
    const existingRes = await client.query<{ id: string; sku: string; track_expiry: boolean }>(
      `SELECT id, sku, COALESCE(track_expiry, false) AS track_expiry
       FROM products WHERE LOWER(sku) = ANY($1::text[])`,
      [skuKeys],
    );
    const existingBySku = new Map(existingRes.rows.map((row) => [row.sku.toLowerCase(), row]));

    const accepted: Array<{ row: ProductRow; rowNumber: number }> = [];
    const masters = new Map<string, ProductRow>();

    for (let i = 0; i < rows.length; i++) {
      const row = { ...rows[i] };
      const rowNumber = rowNumbers[i];
      const key = skuKeyOf(row);
      const existing = existingBySku.get(key);
      const master = masters.get(key);
      if (existing) row.sku = existing.sku;

      const reject = (message: string, type: ImportErrorType = 'VALIDATION') => {
        rejected.push({
          importJobId: jobId,
          rowNumber,
          rawData: rows[i] as unknown as Record<string, string>,
          errorMessage: message,
          errorType: type,
        });
      };

      const qty = typeof row.quantityOnHand === 'number' ? row.quantityOnHand : 0;
      if (!(qty > 0)) {
        reject(`${row.sku} needs Quantity On Hand greater than 0 for store stock.`);
        continue;
      }
      const trackExpiry = existing ? existing.track_expiry || Boolean(row.expiryDate) : Boolean((master ?? row).trackExpiry);
      if (!trackExpiry && row.expiryDate) {
        reject(`${row.sku} does not track expiry. Enable expiry tracking before importing its Expiry Date.`);
        continue;
      }
      if (trackExpiry && !row.expiryDate) {
        reject(`${row.sku} tracks expiry and needs an Expiry Date.`);
        continue;
      }

      if (!master) masters.set(key, row);
      accepted.push({ row, rowNumber });
    }

    const masterRows = [...masters.values()];
    const productResult = await productService.bulkImportProducts(client, masterRows as never, 'SKIP');
    const productIds = new Map<string, string>(productResult.skuToProductId);
    for (const key of skuKeys) {
      const committedId = ctx.tracker.committed.get(key);
      if (committedId) productIds.set(key, committedId);
    }

    for (const { row } of accepted) {
      const productId = productIds.get(skuKeyOf(row));
      if (!productId || !row.expiryDate) continue;
      await client.query(
        `UPDATE products SET track_expiry = true, updated_at = NOW()
         WHERE id = $1 AND COALESCE(track_expiry, false) = false`,
        [productId],
      );
    }

    const stockItems: StoreStockItem[] = [];
    for (const { row, rowNumber } of accepted) {
      const productId = productIds.get(skuKeyOf(row));
      if (!productId) throw new Error(`Product ${row.sku} was not created`);
      const item = {
        productId,
        sku: String(row.sku),
        quantity: Number(row.quantityOnHand),
        costPrice: typeof row.costPrice === 'number' ? row.costPrice : 0,
        batchNumber: typeof row.batchNumber === 'string' ? row.batchNumber : undefined,
        expiryDate: typeof row.expiryDate === 'string' ? row.expiryDate : null,
      };
      const decision = await previewStoreStockItem(client, item, targetStoreLocationId);
      if (decision.kind === 'reject') {
        rejected.push({
          importJobId: jobId,
          rowNumber,
          rawData: row as unknown as Record<string, string>,
          errorMessage: decision.reason,
          errorType: 'VALIDATION',
        });
        continue;
      }
      stockItems.push(item);
    }

    const before = new Map<string, number>();
    for (const item of stockItems) {
      const batchNumber = storeStockBatchNumber(item.sku, item.expiryDate, item.batchNumber);
      const current = await client.query<{ qty: string }>(
        `SELECT COALESCE(SUM(ib.quantity_on_hand), 0)::text AS qty
         FROM inventory_batches b
         JOIN product_lots pl ON pl.inventory_batch_id = b.id
         LEFT JOIN inventory_balances ib
           ON ib.product_lot_id = pl.id
          AND ($3::uuid IS NULL OR ib.store_location_id = $3)
         WHERE b.product_id = $1 AND b.batch_number = $2`,
        [item.productId, batchNumber, targetStoreLocationId],
      );
      before.set(`${item.productId}|${batchNumber}`, Number(current.rows[0]?.qty ?? 0));
    }

    const posted = await createStoreStockImport(
      dbPool,
      stockItems,
      userId || jobId,
      targetStoreLocationId,
      client,
    );

    let inserted = 0;
    let skipped = 0;
    for (const item of stockItems) {
      const batchNumber = storeStockBatchNumber(item.sku, item.expiryDate, item.batchNumber);
      const key = `${item.productId}|${batchNumber}`;
      const previous = before.get(key) ?? 0;
      if (posted.postedBatches.has(key) && previous !== item.quantity) inserted++;
      else skipped++;
    }

    return { inserted, skipped, productIds, warnings: posted.warnings };
  });

  for (const [key, id] of outcome.productIds) {
    if (ctx.tracker.isMultiBatch(key)) ctx.tracker.committed.set(key, id);
  }
  for (const n of rowNumbers) ctx.trackExpiryBlank.delete(n);
  pendingErrors.push(...rejected);

  return {
    inserted: outcome.inserted,
    skipped: outcome.skipped,
    failed: rejected.length,
    glWarnings: outcome.warnings.length,
  };
}

// ── CSV Row Mapping ───────────────────────────────────────

function stripControlCharacters(value: string): string {
  let sanitized = '';
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 32 && code !== 127) {
      sanitized += value[i];
    }
  }
  return sanitized.trim();
}

/**
 * Map a raw CSV row (keyed by header names) to entity field names.
 * Handles case-insensitive header matching.
 * Coerces numeric strings for fields that Zod expects as numbers.
 */
function mapCsvRow(
  record: Record<string, string>,
  fieldMap: Record<string, string>,
  entityType: ImportEntityType,
  dateOrder: DateOrder = 'DMY',
): Record<string, unknown> {
  const result: Record<string, unknown> = {};

  for (const [csvHeader, value] of Object.entries(record)) {
    const normalizedHeader = csvHeader.trim().toLowerCase();
    const fieldName = fieldMap[normalizedHeader];
    if (!fieldName) continue; // Unmapped column — skip silently

    // Sanitize: strip control characters, limit length
    const sanitized = stripControlCharacters(value);
    if (sanitized === '') continue; // Skip empty values

    result[fieldName] = fieldName === 'expiryDate'
      ? normalizeDateString(sanitized, dateOrder)
      : coerceValue(fieldName, sanitized, entityType);
  }

  return result;
}

/**
 * Coerce string values from CSV to the correct JS types.
 * Zod strict() mode needs numbers to actually be numbers, booleans to be booleans.
 */
function coerceValue(fieldName: string, value: string, entityType: ImportEntityType): unknown {
  // Numeric fields
  const numericFields = new Set([
    'costPrice',
    'sellingPrice',
    'taxRate',
    'reorderLevel',
    'conversionFactor',
    'minDaysBeforeExpirySale',
    'creditLimit',
    'quantityOnHand',
  ]);

  if (numericFields.has(fieldName)) {
    // Strip thousand separators (commas/spaces) before parsing: "1,000" → "1000"
    const cleaned = value.replace(/[,\s]/g, '');
    const num = parseFloat(cleaned);
    return isNaN(num) ? value : num; // Let Zod catch NaN values
  }

  // Boolean fields
  const booleanFields = new Set(['isTaxable', 'trackExpiry', 'isActive', 'autoUpdatePrice']);
  if (booleanFields.has(fieldName)) {
    const lower = value.toLowerCase();
    if (['true', '1', 'yes', 'y'].includes(lower)) return true;
    if (['false', '0', 'no', 'n', ''].includes(lower)) return false;
    return value; // Zod will reject invalid booleans
  }

  // UOM alias normalisation — map common abbreviations to canonical enum values
  if (fieldName === 'unitOfMeasure') {
    const uomAliases: Record<string, string> = {
      EA: 'EACH',
      EACH: 'EACH',
      PC: 'PIECE',
      PCS: 'PIECE',
      PIECE: 'PIECE',
      BOX: 'BOX',
      BX: 'BOX',
      CTN: 'CARTON',
      CARTON: 'CARTON',
      KG: 'KG',
      KILO: 'KG',
      KILOGRAM: 'KG',
      L: 'LITER',
      LTR: 'LITER',
      LITER: 'LITER',
      LITRE: 'LITER',
      M: 'METER',
      MTR: 'METER',
      METER: 'METER',
      METRE: 'METER',
      BTL: 'BOTTLE',
      BOTTLE: 'BOTTLE',
      CRT: 'CRATE',
      CRATE: 'CRATE',
      DZ: 'DOZEN',
      DOZ: 'DOZEN',
      DOZEN: 'DOZEN',
      PKT: 'PACKET',
      PACKET: 'PACKET',
      PACK: 'PACK',
      SKT: 'SACHET',
      SACHET: 'SACHET',
      SCK: 'SACK',
      SACK: 'SACK',
      ST: 'STRIP',
      STRIP: 'STRIP',
      TB: 'TABLET',
      TAB: 'TABLET',
      TABLET: 'TABLET',
      TN: 'TIN',
      TIN: 'TIN',
      // Pharmaceutical UoMs
      AMP: 'AMP',
      AMPOULE: 'AMP',
      AMPULE: 'AMP',
      TUBE: 'TUBE',
      TBE: 'TUBE',
      CAP: 'CAPSULE',
      CAPS: 'CAPSULE',
      CAPSULE: 'CAPSULE',
      SYP: 'SYRUP',
      SYRUP: 'SYRUP',
      VIAL: 'VIAL',
      VL: 'VIAL',
      SUPP: 'SUPPOSITORY',
      SUPPOSITORY: 'SUPPOSITORY',
      INJ: 'INJECTION',
      INJECTION: 'INJECTION',
      CREAM: 'CREAM',
      CRM: 'CREAM',
      OINT: 'OINTMENT',
      OINTMENT: 'OINTMENT',
      DROP: 'DROPS',
      DROPS: 'DROPS',
      DRP: 'DROPS',
    };
    const upper = value.toUpperCase();
    if (uomAliases[upper]) return uomAliases[upper];
    // Plurals such as TABLETS, CAPSULES, BOXES
    for (const singular of [upper.replace(/ES$/, ''), upper.replace(/S$/, '')]) {
      if (singular !== upper && uomAliases[singular]) return uomAliases[singular];
    }
    return upper;
  }

  return value;
}

// ── Product Import Defaults ──────────────────────────────

/**
 * Apply smart defaults for imported product rows:
 * 1. If sellingPrice is missing/zero and costPrice > 0, auto-fill at 60% markup
 *    (costPrice × 1.6) using Decimal-safe Money utility.
 *
 * Mutates the row in place.
 */
export function applyProductImportDefaults(row: Record<string, unknown>): void {
  const cost = typeof row.costPrice === 'number' ? row.costPrice : 0;
  const sell = typeof row.sellingPrice === 'number' ? row.sellingPrice : 0;

  if (sell <= 0 && cost > 0) {
    const costDec = Money.parse(cost);
    row.sellingPrice = Money.toNumber(Money.round(costDec.times('1.6')));
  }
}

// ── Deduplication Helpers ─────────────────────────────────

/**
 * Normalise common date formats to YYYY-MM-DD for Zod validation.
 * Accepts: YYYY-MM-DD, DD/MM/YYYY, MM/DD/YYYY, DD-MM-YYYY, MM-DD-YYYY,
 * YYYY/MM/DD, and Excel serial date numbers.
 */
type DateOrder = 'DMY' | 'MDY';

export function normalizeDateString(value: string, order: DateOrder = 'DMY'): string {
  let candidate: string | null = null;

  // Already YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    candidate = value;
  }

  // YYYY/MM/DD
  if (!candidate && /^\d{4}\/\d{2}\/\d{2}$/.test(value)) {
    candidate = value.replace(/\//g, '-');
  }

  // DD/MM/YYYY, MM-DD-YYYY, DD.MM.YYYY etc. (supports / - . separators)
  // Also handles 2-digit years: 00-49 → 2000s, 50-99 → 1900s
  if (!candidate) {
    const slashParts = value.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})$/);
    if (slashParts) {
      const [, a, b, rawYear] = slashParts;
      const aNum = parseInt(a, 10);
      const bNum = parseInt(b, 10);
      // Expand 2-digit year to 4-digit
      let year = rawYear;
      if (rawYear.length === 2) {
        const yy = parseInt(rawYear, 10);
        year = String(yy <= 49 ? 2000 + yy : 1900 + yy);
      }
      // One order for the whole file; a row that contradicts it fails validation.
      candidate = order === 'MDY'
        ? `${year}-${a.padStart(2, '0')}-${b.padStart(2, '0')}`
        : `${year}-${b.padStart(2, '0')}-${a.padStart(2, '0')}`;
    }
  }

  // Excel serial number (e.g., 45678)
  if (!candidate) {
    const serial = parseInt(value, 10);
    if (!isNaN(serial) && serial > 30000 && serial < 100000 && String(serial) === value.trim()) {
      // Excel epoch: 1899-12-30
      candidate = new Date(Date.UTC(1899, 11, 30) + serial * 86400000).toISOString().slice(0, 10);
    }
  }

  // Validate the candidate is a real calendar date (rejects 1900-01-00, 2025-02-30, etc.)
  if (candidate) {
    const [y, m, d] = candidate.split('-').map(Number);
    const dateObj = new Date(y, m - 1, d);
    if (dateObj.getFullYear() === y && dateObj.getMonth() === m - 1 && dateObj.getDate() === d) {
      return candidate;
    }
    // Invalid date — fall through to return original value so Zod rejects it
  }

  // Return as-is — Zod regex will reject it with a clear message
  return value;
}

/**
 * Get a deduplication key for a row based on entity type.
 */
function getDedupeKey(row: Record<string, unknown>, entityType: ImportEntityType): string | null {
  switch (entityType) {
    case 'PRODUCT':
    case 'STORE_STOCK':
      return row.sku ? String(row.sku).toLowerCase() : null;
    case 'CUSTOMER': {
      const name = row.name ? String(row.name).toLowerCase() : '';
      const email = row.email ? String(row.email).toLowerCase() : '';
      return `${name}|${email}`;
    }
    case 'SUPPLIER':
      return row.name ? String(row.name).toLowerCase() : null;
  }
}

/**
 * Check for existing duplicates in the database (used by FAIL strategy).
 */
async function checkExistingDuplicates(
  rows: Record<string, unknown>[],
  entityType: ImportEntityType,
  dbPool: pg.Pool
): Promise<Set<string>> {
  switch (entityType) {
    case 'PRODUCT':
    case 'STORE_STOCK': {
      const skus = rows.map((r) => String(r.sku || '')).filter(Boolean);
      const existing = await importRepo.findExistingProductSkus(skus, dbPool);
      return new Set([...existing].map((s) => s.toLowerCase()));
    }
    case 'SUPPLIER': {
      const names = rows.map((r) => String(r.name || '')).filter(Boolean);
      const existing = await importRepo.findExistingSupplierNames(names, dbPool);
      return new Set([...existing].map((s) => s.toLowerCase()));
    }
    case 'CUSTOMER': {
      const keys = rows.map((r) => ({
        name: String(r.name || ''),
        email: r.email ? String(r.email) : null,
      }));
      return importRepo.findExistingCustomerKeys(keys, dbPool);
    }
  }
}

// ── Zod Schema Selector ──────────────────────────────────

function getZodSchema(entityType: ImportEntityType): ZodSchema {
  switch (entityType) {
    case 'PRODUCT':
    case 'STORE_STOCK':
      return ProductImportSchema;
    case 'CUSTOMER':
      return CreateCustomerSchema;
    case 'SUPPLIER':
      return CreateSupplierSchema;
  }
}

// ── Row Counter ──────────────────────────────────────────

/**
 * Count data rows in a CSV file by streaming (excludes header).
 * Memory-safe — never loads the full file.
 */
interface CsvScan {
  totalRows: number;
  repeatedSkus: Set<string>;
  dateOrder: DateOrder;
}

async function scanCsv(filePath: string, entityType: ImportEntityType): Promise<CsvScan> {
  const parser = parse({
    columns: true,
    skip_empty_lines: true,
    relax_column_count: true,
    bom: true,
  });
  const source = createReadStream(filePath, { highWaterMark: 64 * 1024 });
  source.on('error', (err) => parser.destroy(err));
  source.pipe(parser);

  const fieldMap = getFieldMapForEntity(entityType);
  const seen = new Set<string>();
  const repeatedSkus = new Set<string>();
  let dayFirst = 0;
  let monthFirst = 0;
  let totalRows = 0;
  let columns: Array<[string, string]> = [];
  let columnCount = -1;

  for await (const record of parser as AsyncIterable<Record<string, string>>) {
    totalRows++;
    if (!isProductImport(entityType)) continue;
    const headers = Object.keys(record);
    if (headers.length !== columnCount) {
      columnCount = headers.length;
      columns = headers
        .map((h): [string, string] => [h, fieldMap[h.trim().toLowerCase()]])
        .filter(([, f]) => f === 'sku' || f === 'expiryDate');
    }
    for (const [header, field] of columns) {
      const value = stripControlCharacters(record[header] ?? '');
      if (!value) continue;
      if (field === 'sku') {
        const key = value.toLowerCase();
        if (seen.has(key)) repeatedSkus.add(key);
        else seen.add(key);
      } else {
        const parts = value.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.]\d{2,4}$/);
        if (!parts) continue;
        const a = Number(parts[1]);
        const b = Number(parts[2]);
        if (a > 12 && b <= 12) dayFirst++;
        if (b > 12 && a <= 12) monthFirst++;
      }
    }
  }

  // DD/MM/YYYY unless the file itself shows it uses MM/DD/YYYY.
  const dateOrder: DateOrder = monthFirst > 0 && dayFirst === 0 ? 'MDY' : 'DMY';
  return { totalRows, repeatedSkus, dateOrder };
}
