/**
 * Pure unit tests (no database): canonical JSON, Ed25519 signing / sealed private keys, matching + verification rules.
 */
import { beforeAll, describe, expect, it } from '@jest/globals';
import { canonicalJsonStringify } from '../../../../shared/cross-tenant-transfer/canonicalJson.js';
import { matchImportLine, planVerification, uomNamesCompatible, deriveImportStatus } from '../../../../shared/cross-tenant-transfer/rules.js';
import { SptxManifestSchema, SptxPackageEnvelopeSchema } from '../../../../shared/cross-tenant-transfer/manifestSchema.js';
import {
  acknowledgementPackagePreflightError,
  assertSptxEnvelope,
  normalizeSptxPackagePayload,
} from '../../../../shared/cross-tenant-transfer/packageNormalize.js';

process.env.SPTX_KEY_ENCRYPTION_SECRET = 'unit-test-sptx-wrap-secret-0123456789abcdef';

let crypto: typeof import('./sptxCrypto.js');
beforeAll(async () => {
  crypto = await import('./sptxCrypto.js');
  crypto.__resetSptxCryptoCache();
});

describe('canonicalJsonStringify', () => {
  it('is key-order independent and drops undefined members', () => {
    const a = canonicalJsonStringify({ b: 1, a: [{ y: 2, x: 1 }], u: undefined });
    const b = canonicalJsonStringify({ a: [{ x: 1, y: 2 }], b: 1 });
    expect(a).toBe(b);
    expect(a).toBe('{"a":[{"x":1,"y":2}],"b":1}');
  });
  it('rejects non-finite numbers', () => {
    expect(() => canonicalJsonStringify({ n: Number.NaN })).toThrow();
    expect(() => canonicalJsonStringify({ n: Number.POSITIVE_INFINITY })).toThrow();
  });
});

describe('sptxCrypto', () => {
  it('generates a sealed Ed25519 key; private key never appears in plaintext', () => {
    const k = crypto.generateSigningKey();
    expect(k.algorithm).toBe('Ed25519');
    expect(Buffer.from(k.publicKey, 'base64')).toHaveLength(32);
    expect(k.fingerprint).toBe(crypto.fingerprintPublicKey(k.publicKey));
    expect(k.encryptionScheme).toBe('AES-256-GCM');
    expect(k.privateKeyEncrypted.split('.')).toHaveLength(3);
    const priv = crypto.unsealPrivateKey(k.privateKeyEncrypted);
    const pkcs8 = priv.export({ format: 'der', type: 'pkcs8' }) as Buffer;
    expect(k.privateKeyEncrypted).not.toContain(pkcs8.toString('base64'));
    expect(crypto.isValidPublicKeyBase64(k.publicKey)).toBe(true);
    expect(crypto.isValidPublicKeyBase64('AAAA')).toBe(false);
  });

  it('sign → verify round trip; any manifest change or different key fails', () => {
    const k = crypto.generateSigningKey();
    const manifest = { transferUuid: '1', lines: [{ qty: 10 }], meta: { z: 1, a: 2 } };
    const signed = crypto.signManifest(manifest, k.privateKeyEncrypted);
    expect(crypto.verifyManifestSignature({ meta: { a: 2, z: 1 }, lines: [{ qty: 10 }], transferUuid: '1' }, signed.signature, k.publicKey)).toBe(true);
    expect(crypto.manifestHashMatches(manifest, signed.manifestSha256)).toBe(true);
    expect(crypto.verifyManifestSignature({ ...manifest, lines: [{ qty: 11 }] }, signed.signature, k.publicKey)).toBe(false);
    const other = crypto.generateSigningKey();
    expect(crypto.verifyManifestSignature(manifest, signed.signature, other.publicKey)).toBe(false);
    expect(crypto.verifyManifestSignature(manifest, 'not-base64!!', k.publicKey)).toBe(false);
  });

  it('sealed key cannot be opened with a different wrapping secret', () => {
    const k = crypto.generateSigningKey();
    const original = process.env.SPTX_KEY_ENCRYPTION_SECRET;
    process.env.SPTX_KEY_ENCRYPTION_SECRET = 'a-completely-different-wrapping-secret-9876543210';
    crypto.__resetSptxCryptoCache();
    try {
      expect(() => crypto.unsealPrivateKey(k.privateKeyEncrypted)).toThrow();
    } finally {
      process.env.SPTX_KEY_ENCRYPTION_SECRET = original;
      crypto.__resetSptxCryptoCache();
    }
    expect(() => crypto.unsealPrivateKey(k.privateKeyEncrypted)).not.toThrow();
  });
});

describe('manifest schema', () => {
  const party = (id: string, slug: string) => ({ tenantId: id, tenantSlug: slug, tenantName: slug.toUpperCase() });
  const base = {
    documentVersion: 1,
    transferUuid: '6f1c0e1e-1111-4a2b-8b3c-aaaaaaaaaaaa',
    createdAt: new Date().toISOString(),
    sender: party('6f1c0e1e-2222-4a2b-8b3c-aaaaaaaaaaaa', 'alpha'),
    destination: party('6f1c0e1e-3333-4a2b-8b3c-aaaaaaaaaaaa', 'beta'),
    dispatch: { dispatchNumber: 'XT-2026-00001', dispatchDate: '2026-12-06', dispatchedBy: 'user-1', dispatchedByName: null, sourceStoreCode: null, sourceStoreName: null, notes: null, totalCost: 10, currency: null },
    lines: [{ lineNumber: 1, senderProductId: '6f1c0e1e-4444-4a2b-8b3c-aaaaaaaaaaaa', sku: 'S', barcode: null, name: 'N', description: null, category: null, baseUom: 'Each', uom: null, conversionFactor: 1, enteredQty: 1, quantityBase: 1, lotNumber: null, expiryDate: null, manufacturingDate: null, unitCost: 10, notes: null }],
  };
  it('rejects sender == destination and duplicate line numbers', () => {
    expect(SptxManifestSchema.safeParse(base).success).toBe(true);
    expect(SptxManifestSchema.safeParse({ ...base, destination: base.sender }).success).toBe(false);
    expect(SptxManifestSchema.safeParse({ ...base, lines: [base.lines[0], { ...base.lines[0] }] }).success).toBe(false);
    expect(SptxManifestSchema.safeParse({ ...base, lines: [{ ...base.lines[0], quantityBase: 0 }] }).success).toBe(false);
    expect(SptxManifestSchema.safeParse({ ...base, extra: 1 }).success).toBe(false);
  });
  it('envelope rejects unknown format/version', () => {
    expect(SptxPackageEnvelopeSchema.safeParse({ format: 'ZIP', version: 1, kind: 'TRANSFER', manifest: {}, integrity: { algorithm: 'SHA-256', manifestSha256: 'a'.repeat(64) }, signature: { algorithm: 'Ed25519', keyId: 'k', keyFingerprint: 'b'.repeat(64), keyVersion: 1, value: 'c'.repeat(88) } }).success).toBe(false);
    expect(SptxPackageEnvelopeSchema.safeParse({ format: 'SPTX', version: 1, kind: 'TRANSFER', manifest: {}, integrity: { algorithm: 'SHA-256', manifestSha256: 'a'.repeat(64) }, signature: { algorithm: 'Ed25519', keyId: 'k', keyFingerprint: 'b'.repeat(64), keyVersion: 1, value: 'c'.repeat(88) } }).success).toBe(true);
  });
});

describe('acknowledgement package preflight', () => {
  const envelope = {
    format: 'SPTX' as const,
    version: 1 as const,
    kind: 'ACKNOWLEDGEMENT' as const,
    manifest: {},
    integrity: { algorithm: 'SHA-256' as const, manifestSha256: 'a'.repeat(64) },
    signature: {
      algorithm: 'Ed25519' as const,
      keyId: 'k',
      keyFingerprint: 'b'.repeat(64),
      keyVersion: 1,
      value: 'c'.repeat(88),
    },
  };

  it('normalizes double-encoded JSON and { package } wrappers', () => {
    expect(normalizeSptxPackagePayload(JSON.stringify(envelope))).toEqual(envelope);
    expect(normalizeSptxPackagePayload({ package: envelope })).toEqual(envelope);
    expect(normalizeSptxPackagePayload({ success: true, data: envelope })).toEqual(envelope);
  });

  it('accepts a valid acknowledgement envelope', () => {
    expect(acknowledgementPackagePreflightError(envelope)).toBeNull();
    expect(assertSptxEnvelope(envelope, 'ACKNOWLEDGEMENT').kind).toBe('ACKNOWLEDGEMENT');
  });

  it('rejects a transfer package with an actionable message', () => {
    const msg = acknowledgementPackagePreflightError({ ...envelope, kind: 'TRANSFER' });
    expect(msg).toMatch(/transfer package/i);
    expect(msg).toMatch(/-ack\.sptx/i);
  });

  it('rejects identity-card shaped JSON as malformed', () => {
    const msg = acknowledgementPackagePreflightError({
      tenantId: '6f1c0e1e-2222-4a2b-8b3c-aaaaaaaaaaaa',
      publicKey: 'x',
      keyFingerprint: 'y',
    });
    expect(msg).toMatch(/malformed/i);
  });
});

describe('rules', () => {
  const line = { senderProductId: 'p', sku: 'SKU-1', barcode: '123', name: 'Thing', baseUom: 'Each', quantityBase: 2, conversionFactor: 1 };
  const cand = (id: string, uom = 'Each') => ({ productId: id, sku: `L-${id}`, barcode: '123', name: id, baseUomName: uom, isActive: true });
  it('matching priority: mapping > unique barcode > unique SKU; ambiguity and missing reported', () => {
    expect(matchImportLine({ line, mapping: cand('m'), barcodeMatches: [cand('b')], skuMatches: [cand('s')] })).toMatchObject({ status: 'MATCHED_MAPPING', localProductId: 'm' });
    expect(matchImportLine({ line, mapping: null, barcodeMatches: [cand('b')], skuMatches: [cand('s')] })).toMatchObject({ status: 'MATCHED_BARCODE', localProductId: 'b' });
    expect(matchImportLine({ line, mapping: null, barcodeMatches: [], skuMatches: [cand('s')] })).toMatchObject({ status: 'MATCHED_SKU', localProductId: 's' });
    expect(matchImportLine({ line, mapping: null, barcodeMatches: [cand('b1'), cand('b2')], skuMatches: [] })).toMatchObject({ status: 'AMBIGUOUS_MATCH', localProductId: null });
    expect(matchImportLine({ line, mapping: null, barcodeMatches: [], skuMatches: [] })).toMatchObject({ status: 'MISSING_FROM_CATALOGUE' });
    expect(matchImportLine({ line, mapping: null, barcodeMatches: [cand('b', 'Kilogram')], skuMatches: [] })).toMatchObject({ status: 'UOM_INCOMPATIBLE' });
    expect(matchImportLine({ line: { ...line, sku: ' ' }, mapping: null, barcodeMatches: [cand('b')], skuMatches: [] })).toMatchObject({ status: 'INVALID_PRODUCT_DATA' });
    expect(matchImportLine({ line, mapping: { ...cand('m'), isActive: false }, barcodeMatches: [], skuMatches: [] })).toMatchObject({ status: 'INVALID_PRODUCT_DATA' });
  });
  it('uom aliases', () => {
    expect(uomNamesCompatible('pcs', 'Each')).toBe(true);
    expect(uomNamesCompatible('KG', 'kilogram')).toBe(true);
    expect(uomNamesCompatible('kg', 'litre')).toBe(false);
    expect(uomNamesCompatible(null, 'kg')).toBe(true);
  });
  it('planVerification derives shortage/excess/lot/expiry discrepancies and guards quantities', () => {
    const plan = planVerification({ dispatchedQty: 10, observedQty: 8, acceptedQty: 7, senderLotNumber: 'L1', observedLotNumber: 'L2', senderExpiryDate: '2027-01-01', observedExpiryDate: '2026-01-01', today: '2026-12-06' });
    expect(plan.rejectedQty).toBe(1);
    expect(plan.variance).toBe(-2); // observed − dispatched; the extra rejected unit is DAMAGE/other, recorded by the receiver
    expect(plan.impliedDiscrepancies.map((d) => d.type).sort()).toEqual(['EXPIRED_GOODS', 'SHORTAGE', 'WRONG_BATCH']);
    expect(planVerification({ dispatchedQty: 10, observedQty: 12, acceptedQty: 10, senderLotNumber: null, observedLotNumber: null, senderExpiryDate: null, observedExpiryDate: null, today: '2026-12-06' }).impliedDiscrepancies.map((d) => d.type)).toEqual(['EXCESS']);
    expect(() => planVerification({ dispatchedQty: 10, observedQty: 8, acceptedQty: 9, senderLotNumber: null, observedLotNumber: null, senderExpiryDate: null, observedExpiryDate: null, today: '2026-12-06' })).toThrow(/cannot exceed/);
    expect(() => planVerification({ dispatchedQty: 10, observedQty: 12, acceptedQty: 12, senderLotNumber: null, observedLotNumber: null, senderExpiryDate: null, observedExpiryDate: null, today: '2026-12-06' })).toThrow(/sender-dispatched/);
  });
  it('deriveImportStatus', () => {
    const l = (o: Partial<{ resolutionStatus: string; acceptedQty: number | null; openDiscrepancies: number }>) => ({ resolutionStatus: 'RESOLVED', localProductId: 'lp', observedQty: o.acceptedQty ?? null, acceptedQty: null, openDiscrepancies: 0, ...o }) as Parameters<typeof deriveImportStatus>[0][number];
    expect(deriveImportStatus([l({ resolutionStatus: 'UNRESOLVED' }), l({})], 'IMPORTED')).toBe('PRODUCT_REVIEW_REQUIRED');
    expect(deriveImportStatus([l({}), l({})], 'IMPORTED')).toBe('READY_FOR_VERIFICATION');
    expect(deriveImportStatus([l({ acceptedQty: 1 }), l({})], 'READY_FOR_VERIFICATION')).toBe('RECEIVING_IN_PROGRESS');
    expect(deriveImportStatus([l({ acceptedQty: 1, openDiscrepancies: 1 }), l({ acceptedQty: 2 })], 'RECEIVING_IN_PROGRESS')).toBe('DISCREPANCY_REVIEW');
    expect(deriveImportStatus([l({ acceptedQty: 1 }), l({ acceptedQty: 2 })], 'RECEIVING_IN_PROGRESS')).toBe('RECEIVED_PENDING_POSTING');
    expect(deriveImportStatus([l({ acceptedQty: 1 })], 'RECEIVED_POSTED')).toBe('RECEIVED_POSTED');
  });
});
