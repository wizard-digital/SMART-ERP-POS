/**
 * Local OCR facade — prefers Tesseract CLI when opted-in and installed,
 * otherwise uses on-host tesseract.js. Never sends tenant bytes to cloud OCR.
 */
import { tesseractCliOcr, type OcrEngine, type OcrRecognizeResult } from './tesseractCliOcr.js';
import { tesseractJsOcr } from './tesseractJsOcr.js';

function ocrForcedOff(): boolean {
  const v = String(process.env.DOCINT_OCR_ENABLED || '').toLowerCase();
  return v === '0' || v === 'false' || v === 'no' || v === 'off';
}

export const localOcr: OcrEngine = {
  id: 'local-ocr',
  sendsDataExternally: false,
  async isAvailable(): Promise<boolean> {
    if (ocrForcedOff()) return false;
    if (await tesseractCliOcr.isAvailable()) return true;
    return tesseractJsOcr.isAvailable();
  },
  async recognize(buffer: Buffer, mimeType: string): Promise<OcrRecognizeResult> {
    if (ocrForcedOff()) {
      return {
        text: '',
        warnings: [
          'OCR is disabled (DOCINT_OCR_ENABLED=0). Photographed/scanned pages stay in review until OCR is enabled.',
        ],
        meanConfidence: null,
      };
    }
    if (await tesseractCliOcr.isAvailable()) {
      return tesseractCliOcr.recognize(buffer, mimeType);
    }
    return tesseractJsOcr.recognize(buffer, mimeType);
  },
};

export async function isLocalOcrEnabled(): Promise<boolean> {
  return localOcr.isAvailable();
}
