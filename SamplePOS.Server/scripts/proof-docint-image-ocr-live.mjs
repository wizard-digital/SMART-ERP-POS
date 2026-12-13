/**
 * Live proof: OCR a real DocInt-uploaded JPEG through localOcr + imageOcrProvider.
 * Writes PROOF_DOCINT_IMAGE_OCR_LIVE.json (+ sha256) and .md at repo root.
 * Does not post PO/GR/journals.
 *
 * Run: npx tsx scripts/proof-docint-image-ocr-live.mjs [optionalJpegPath]
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(serverRoot, '..');

const IMAGE =
  process.argv[2] ||
  path.join(
    serverRoot,
    'uploads/documents/2026/12/WhatsApp_Image_2026_12_13_at_9_12_35_PM_1797196828677_ff580c5e-7748-4858-9a59-a2320b53cafb.jpeg',
  );

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function load(absPath) {
  return import(pathToFileURL(absPath).href);
}

async function main() {
  const started = Date.now();
  const buf = await fs.readFile(IMAGE);
  const hash = sha256(buf);
  const magic = buf.subarray(0, 3).toString('hex');

  if (process.env.DOCINT_OCR_ENABLED === '0') delete process.env.DOCINT_OCR_ENABLED;

  const { detectFileSignature } = await load(
    path.join(serverRoot, 'src/modules/document-intelligence/fileSignature.ts'),
  );
  const { localOcr, isLocalOcrEnabled } = await load(
    path.join(serverRoot, 'src/modules/document-intelligence/extraction/ocr/localOcr.ts'),
  );
  const { imageOcrProvider } = await load(
    path.join(serverRoot, 'src/modules/document-intelligence/extraction/imageOcrProvider.ts'),
  );
  const ssot = await load(path.join(repoRoot, 'shared/domain/documentIntelligenceSsot.ts'));
  const workflow = await load(path.join(repoRoot, 'shared/domain/documentIntelligenceWorkflowSsot.ts'));

  const detected = detectFileSignature(buf, path.basename(IMAGE));
  const ocrAvailable = await isLocalOcrEnabled();

  console.error('[proof] OCR available=', ocrAvailable, 'kind=', detected.kind, 'bytes=', buf.length);

  const ocrStarted = Date.now();
  const ocr = await localOcr.recognize(buf, detected.mimeType);
  const ocrMs = Date.now() - ocrStarted;
  console.error('[proof] recognize done chars=', (ocr.text || '').length, 'ms=', ocrMs);

  const extractStarted = Date.now();
  const extraction = await imageOcrProvider.extract({
    buffer: buf,
    detectedMimeType: detected.mimeType,
    originalFilename: path.basename(IMAGE),
    kind: detected.kind,
  });
  const extractMs = Date.now() - extractStarted;

  const fakeQueuedState = ssot.createInitialDocIntelligenceState({
    contentHash: hash,
    detectedMimeType: detected.mimeType,
    originalFilename: path.basename(IMAGE),
  });
  fakeQueuedState.status = 'QUEUED';
  const workbenchQueued = workflow.docIntelligenceWorkbench(fakeQueuedState);

  const facts = {
    proofId: 'PROOF_DOCINT_IMAGE_OCR_LIVE',
    generatedAt: new Date().toISOString(),
    elapsedMs: Date.now() - started,
    sourceImage: {
      path: path.relative(repoRoot, IMAGE).replaceAll('\\', '/'),
      bytes: buf.length,
      sha256: hash,
      magicHex: magic,
      detectedKind: detected.kind,
      detectedMime: detected.mimeType,
      jpegMagicOk: magic === 'ffd8ff',
    },
    ocr: {
      available: ocrAvailable,
      engineId: localOcr.id,
      sendsDataExternally: localOcr.sendsDataExternally,
      recognizeMs: ocrMs,
      textChars: (ocr.text || '').length,
      textPreview: (ocr.text || '').slice(0, 1500),
      meanConfidence: ocr.meanConfidence ?? null,
      warnings: ocr.warnings,
      hasReadableText: Boolean(ocr.text && ocr.text.trim().length >= 20),
    },
    extraction: {
      providerId: extraction.providerId,
      providerVersion: extraction.providerVersion,
      extractMs,
      documentTypeHint: extraction.header?.documentTypeHint ?? null,
      supplierName: extraction.header?.supplierName ?? null,
      externalDocumentNumber: extraction.header?.externalDocumentNumber ?? null,
      documentDate: extraction.header?.documentDate ?? null,
      currency: extraction.header?.currency ?? null,
      total: extraction.header?.total ?? null,
      lineCount: extraction.lines?.length ?? 0,
      linesPreview: (extraction.lines || []).slice(0, 10).map((l) => ({
        n: l.sourceLineNumber,
        description: l.description,
        qty: l.quantity,
        uom: l.uom,
        unitPrice: l.unitPrice,
      })),
      warnings: extraction.warnings,
      rawTextPreviewChars: (extraction.header?.rawTextPreview || '').length,
    },
    lifecycleGates: {
      canReprocessQueued: ssot.canReprocessDocIntelligence('QUEUED'),
      canTransitionQueuedToProcessing: ssot.canTransitionDocIntelligenceStatus('QUEUED', 'PROCESSING'),
      queuedRetryAllowed: workbenchQueued.actions.retry.allowed,
      queuedCancelAllowed: workbenchQueued.actions.cancel.allowed,
      queuedDraftPoAllowed: workbenchQueued.actions.draftPo.allowed,
    },
  };

  facts.acceptance = {
    jpegAcceptedBySignature: facts.sourceImage.detectedKind === 'jpeg' && facts.sourceImage.jpegMagicOk,
    ocrEngineAvailable: facts.ocr.available,
    ocrReturnedText: facts.ocr.hasReadableText,
    imageProviderUsed: facts.extraction.providerId === 'image-ocr',
    queuedCanEnterProcessing: facts.lifecycleGates.canTransitionQueuedToProcessing,
    queuedCanRetry: facts.lifecycleGates.canReprocessQueued && facts.lifecycleGates.queuedRetryAllowed,
    noCloudOcr: facts.ocr.sendsDataExternally === false,
  };
  facts.verdict = Object.values(facts.acceptance).every(Boolean) ? 'PASS' : 'FAIL';

  const outJson = path.join(repoRoot, 'PROOF_DOCINT_IMAGE_OCR_LIVE.json');
  const outMd = path.join(repoRoot, 'PROOF_DOCINT_IMAGE_OCR_LIVE.md');
  const jsonBody = `${JSON.stringify(facts, null, 2)}\n`;
  await fs.writeFile(outJson, jsonBody);
  const jsonHash = sha256(Buffer.from(jsonBody));
  await fs.writeFile(`${outJson}.sha256`, `${jsonHash}\n`);

  const md = `# PROOF — Document Intelligence Image OCR (Live)

**Verdict:** ${facts.verdict}  
**Generated:** ${facts.generatedAt}  
**Elapsed:** ${facts.elapsedMs} ms  
**Evidence SHA-256:** \`${jsonHash}\`

## Source image (actual upload)

| Field | Value |
|---|---|
| Path | \`${facts.sourceImage.path}\` |
| Bytes | ${facts.sourceImage.bytes} |
| SHA-256 | \`${facts.sourceImage.sha256}\` |
| Magic | \`${facts.sourceImage.magicHex}\` (JPEG=${facts.sourceImage.jpegMagicOk}) |
| Detected | ${facts.sourceImage.detectedKind} / ${facts.sourceImage.detectedMime} |

## OCR (localOcr)

| Field | Value |
|---|---|
| Available | ${facts.ocr.available} |
| Engine | ${facts.ocr.engineId} |
| External send | ${facts.ocr.sendsDataExternally} |
| Recognize ms | ${facts.ocr.recognizeMs} |
| Text chars | ${facts.ocr.textChars} |
| Mean confidence | ${facts.ocr.meanConfidence ?? 'n/a'} |
| Readable text (≥20 chars) | ${facts.ocr.hasReadableText} |

### Text preview

\`\`\`
${facts.ocr.textPreview || '(empty)'}
\`\`\`

### Warnings

${(facts.ocr.warnings || []).map((w) => `- ${w}`).join('\n') || '- (none)'}

## Extraction (imageOcrProvider)

| Field | Value |
|---|---|
| Provider | ${facts.extraction.providerId}@${facts.extraction.providerVersion} |
| Extract ms | ${facts.extraction.extractMs} |
| Type hint | ${facts.extraction.documentTypeHint} |
| Supplier | ${facts.extraction.supplierName ?? '—'} |
| Doc # | ${facts.extraction.externalDocumentNumber ?? '—'} |
| Date | ${facts.extraction.documentDate ?? '—'} |
| Currency | ${facts.extraction.currency ?? '—'} |
| Total | ${facts.extraction.total ?? '—'} |
| Lines | ${facts.extraction.lineCount} |

### Lines preview

\`\`\`json
${JSON.stringify(facts.extraction.linesPreview, null, 2)}
\`\`\`

## Lifecycle gates (QUEUED stuck-bug regression)

| Gate | Result |
|---|---|
| canReprocess(QUEUED) | ${facts.lifecycleGates.canReprocessQueued} |
| QUEUED → PROCESSING | ${facts.lifecycleGates.canTransitionQueuedToProcessing} |
| Workbench retry on QUEUED | ${facts.lifecycleGates.queuedRetryAllowed} |
| Workbench cancel on QUEUED | ${facts.lifecycleGates.queuedCancelAllowed} |

## Acceptance

${Object.entries(facts.acceptance)
  .map(([k, v]) => `- ${v ? 'PASS' : 'FAIL'} — ${k}`)
  .join('\n')}

## Notes

- Runs against the **real uploaded WhatsApp JPEG** under \`uploads/documents\`.
- OCR is **on-host** (tesseract.js / CLI). No cloud OCR.
- Does **not** create PO, GR, AP, or journals.
`;

  await fs.writeFile(outMd, md);
  console.log(
    JSON.stringify(
      {
        verdict: facts.verdict,
        outJson,
        outMd,
        jsonHash,
        acceptance: facts.acceptance,
        textChars: facts.ocr.textChars,
        meanConfidence: facts.ocr.meanConfidence,
        lines: facts.extraction.lineCount,
        supplierName: facts.extraction.supplierName,
        total: facts.extraction.total,
      },
      null,
      2,
    ),
  );
  if (facts.verdict !== 'PASS') process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
