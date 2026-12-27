import type { DocIntFieldReview as FieldReview } from '@shared/domain/documentIntelligenceFieldReview';

export function docIntFormatValue(v: unknown): string {
  if (v == null || v === '') return '—';
  if (typeof v === 'number') {
    return Number.isNaN(v) ? '—' : v.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 });
  }
  return String(v);
}

export function docIntBasisLabel(f: FieldReview): string {
  if (
    (f.field === 'batch' || f.field === 'expiry') &&
    f.basis === 'missing' &&
    f.originalValue
  ) {
    return f.leftBlank ? 'Cleared by user' : 'No current value';
  }
  switch (f.basis) {
    case 'computed':
      return f.field === 'quantity'
        ? 'Calculated: amount ÷ unit cost'
        : f.field === 'unitPrice'
          ? 'Calculated: amount ÷ quantity'
          : f.field === 'lineTotal'
            ? 'Calculated: quantity × unit cost'
            : 'Calculated';
    case 'printed':
      return 'From document';
    case 'entered':
      return 'Entered by user';
    case 'conflict':
      return 'Uncertain';
    case 'adjusted':
      return 'Adjusted from document reading';
    case 'ambiguous':
      return 'Ambiguous';
    case 'unreadable':
      return 'Could not be read';
    default:
      return 'Not on document';
  }
}
