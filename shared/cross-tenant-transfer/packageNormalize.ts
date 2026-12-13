/**
 * Coerce uploaded / downloaded .sptx payloads into the envelope object the server expects,
 * and produce actionable messages when the wrong file (or a broken one) is supplied.
 */
import { SptxPackageEnvelopeSchema, type SptxPackageEnvelope } from './manifestSchema.js';

/** Unwrap double-encoded JSON, `{ package: … }`, or `{ success, data: … }` wrappers. */
export function normalizeSptxPackagePayload(raw: unknown): unknown {
  let cur: unknown = raw;
  for (let i = 0; i < 2; i++) {
    if (typeof cur !== 'string') break;
    try {
      cur = JSON.parse(cur) as unknown;
    } catch {
      return raw;
    }
  }
  if (!cur || typeof cur !== 'object' || Array.isArray(cur)) return cur;
  const o = cur as Record<string, unknown>;
  if (!('format' in o) && o.package != null) {
    return normalizeSptxPackagePayload(o.package);
  }
  if (!('format' in o) && o.success === true && o.data != null) {
    return normalizeSptxPackagePayload(o.data);
  }
  return cur;
}

export function formatSptxEnvelopeIssues(raw: unknown): string {
  const env = SptxPackageEnvelopeSchema.safeParse(raw);
  if (env.success) return '';
  return env.error.issues
    .slice(0, 5)
    .map((i) => `${i.path.join('.') || 'package'}: ${i.message}`)
    .join('; ');
}

/**
 * Pre-flight for sender-side acknowledgement import.
 * Returns a user-facing error string, or null when the payload is an ACKNOWLEDGEMENT envelope.
 */
export function acknowledgementPackagePreflightError(raw: unknown): string | null {
  const normalized = normalizeSptxPackagePayload(raw);
  const env = SptxPackageEnvelopeSchema.safeParse(normalized);
  if (!env.success) {
    const detail = formatSptxEnvelopeIssues(normalized);
    if (detail) return `Acknowledgement package is malformed (${detail})`;
    return 'Acknowledgement package is malformed';
  }
  if (env.data.kind !== 'ACKNOWLEDGEMENT') {
    return (
      'This file is a transfer package (.sptx), not an acknowledgement. ' +
      'Ask your partner to open Partner inbound → that transfer → Download acknowledgement ' +
      '(the file name ends with -ack.sptx), then import that file here.'
    );
  }
  return null;
}

/** Assert a download/export response is a real SPTX envelope (optionally of a specific kind). */
export function assertSptxEnvelope(raw: unknown, expectedKind?: SptxPackageEnvelope['kind']): SptxPackageEnvelope {
  const normalized = normalizeSptxPackagePayload(raw);
  const env = SptxPackageEnvelopeSchema.safeParse(normalized);
  if (!env.success) {
    const detail = formatSptxEnvelopeIssues(normalized);
    throw new Error(detail ? `Invalid .sptx package (${detail})` : 'Invalid .sptx package');
  }
  if (expectedKind && env.data.kind !== expectedKind) {
    throw new Error(`Expected a ${expectedKind} package, got ${env.data.kind}`);
  }
  return env.data;
}
