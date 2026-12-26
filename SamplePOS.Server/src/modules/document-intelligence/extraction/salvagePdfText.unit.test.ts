import { describe, expect, it } from '@jest/globals';
import { salvagePdfText } from './salvagePdfText.js';
import { pdfEmbeddedTextProvider } from './pdfEmbeddedTextProvider.js';

function brokenXrefPdf(showText: string[]): Buffer {
  const ops = showText.map((s) => `(${s.replace(/[()\\]/g, '\\$&')}) Tj`).join('\n');
  const stream = `BT\n${ops}\nET\n`;
  const body = `%PDF-1.4
1 0 obj
<< /Length ${stream.length} >>
endobj
stream
${stream}endstream
xref
0 1
0000000000 65535 f 
trailer
<< /Size 1 >>
startxref
99999999
%%EOF
`;
  return Buffer.from(body, 'latin1');
}

describe('salvagePdfText', () => {
  it('recovers Tj literals when the xref table is unusable', () => {
    const buf = brokenXrefPdf(['INVOICE', 'PHARMACURE COMPANY LIMITED', 'Invoice No.', 'PP/SAL/014/26']);
    const { text } = salvagePdfText(buf);
    expect(text).toMatch(/INVOICE/);
    expect(text).toMatch(/PHARMACURE COMPANY LIMITED/);
    expect(text).toMatch(/PP\/SAL\/014\/26/);
  });

  it('decodes hex TJ operators used by native ERP PDFs', () => {
    const hex = Buffer.from('HENBER PHARMACY', 'ascii').toString('hex');
    const stream = `BT\n[<${hex}> 0] TJ\nET\n`;
    const body = `%PDF-1.4
stream
${stream}endstream
%%EOF
`;
    const { text } = salvagePdfText(Buffer.from(body, 'latin1'));
    expect(text).toMatch(/HENBER PHARMACY/);
  });

  it('stays fast on large binary image data with stray brackets (no quadratic scan)', () => {
    const noise = Buffer.alloc(3 * 1024 * 1024);
    for (let i = 0; i < noise.length; i++) noise[i] = i % 97 === 0 ? 0x5b : i % 89 === 0 ? 0x28 : 0x41 + (i % 23);
    const text = `BT\n(BATCH B123) Tj\n[(EXP ) 120 (12/2027)] TJ\nET\n`;
    const body = Buffer.concat([
      Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /XObject /Subtype /Image /Length 1 >>\nstream\n', 'latin1'),
      noise,
      Buffer.from(`\nendstream\nendobj\n2 0 obj\n<< /Length ${text.length} >>\nstream\n${text}endstream\nendobj\n%%EOF\n`, 'latin1'),
    ]);
    const started = Date.now();
    const out = salvagePdfText(body);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(out.text.split('\n')).toEqual(['BATCH B123', 'EXP 12/2027']);
  });

  it('keeps a literal containing ] inside a TJ array', () => {
    const body = `%PDF-1.4\nstream\nBT\n[(Pack [x10]) 0 (tabs)] TJ\nET\nendstream\n%%EOF\n`;
    expect(salvagePdfText(Buffer.from(body, 'latin1')).text).toBe('Pack [x10]tabs');
  });
});

describe('pdfEmbeddedTextProvider — broken xref PDF', () => {
  it('does not stop at bad XRef — recovers text and classifies', async () => {
    const buf = brokenXrefPdf([
      'INVOICE',
      'PHARMACURE COMPANY LIMITED',
      'Invoice No.',
      'PP/SAL/014/26',
      'Dated',
      '4-Dec-2026',
      'This is a Computer Generated Invoice',
      'Total',
      '354,000.00',
    ]);
    const result = await pdfEmbeddedTextProvider.extract({
      buffer: buf,
      detectedMimeType: 'application/pdf',
      originalFilename: 'dental invoice.pdf',
      kind: 'pdf',
    });
    expect(result.warnings.join(' ')).not.toMatch(/PDF text extraction failed: bad XRef/i);
    expect(result.header.rawTextPreview).toMatch(/INVOICE/);
    expect(result.header.documentTypeHint).toBe('SUPPLIER_TAX_INVOICE');
    expect(result.header.externalDocumentNumber).toBe('PP/SAL/014/26');
    expect(result.header.supplierName).toMatch(/PHARMACURE/i);
  });
});
