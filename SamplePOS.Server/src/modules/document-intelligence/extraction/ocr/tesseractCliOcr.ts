/**
 * Local OCR via Tesseract CLI — no tenant bytes leave the host.
 * Disabled unless DOCINT_OCR_ENABLED=1 and `tesseract` is on PATH.
 * Replaceable: other OcrEngine implementations can be registered later.
 */
import { execFile } from 'child_process';
import { promisify } from 'util';
import { mkdtemp, writeFile, readFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { randomBytes } from 'crypto';

const execFileAsync = promisify(execFile);

export interface OcrRecognizeResult {
  text: string;
  warnings: string[];
  meanConfidence?: number | null;
  orientationDegrees?: number | null;
}

export interface OcrEngine {
  readonly id: string;
  readonly sendsDataExternally: boolean;
  isAvailable(): Promise<boolean>;
  recognize(buffer: Buffer, mimeType: string): Promise<OcrRecognizeResult>;
}

const MAX_OCR_BYTES = 10 * 1024 * 1024;

function ocrOptedIn(): boolean {
  const v = String(process.env.DOCINT_OCR_ENABLED || '').toLowerCase();
  return v === '1' || v === 'true' || v === 'yes';
}

let cachedAvailable: boolean | null = null;

export const tesseractCliOcr: OcrEngine = {
  id: 'tesseract-cli',
  sendsDataExternally: false,
  async isAvailable(): Promise<boolean> {
    if (!ocrOptedIn()) return false;
    if (cachedAvailable != null) return cachedAvailable;
    try {
      await execFileAsync('tesseract', ['--version'], { timeout: 5000, windowsHide: true });
      cachedAvailable = true;
    } catch {
      cachedAvailable = false;
    }
    return cachedAvailable;
  },
  async recognize(buffer: Buffer, mimeType: string): Promise<OcrRecognizeResult> {
    const warnings: string[] = [];
    if (buffer.length > MAX_OCR_BYTES) {
      return { text: '', warnings: ['OCR skipped: file exceeds 10MB limit'], meanConfidence: null };
    }
    if (!(await this.isAvailable())) {
      return {
        text: '',
        warnings: [
          'OCR is not active. Set DOCINT_OCR_ENABLED=1 and install Tesseract locally (no cloud). Photographed/scanned pages stay in review until then.',
        ],
        meanConfidence: null,
      };
    }
    const dir = await mkdtemp(join(tmpdir(), 'docint-ocr-'));
    const ext =
      mimeType.includes('png') ? '.png' : mimeType.includes('tiff') ? '.tif' : mimeType.includes('pdf') ? '.pdf' : '.jpg';
    const inFile = join(dir, `page${ext}`);
    const outBase = join(dir, `out-${randomBytes(4).toString('hex')}`);
    try {
      await writeFile(inFile, buffer);
      let orientationDegrees: number | null = null;
      try {
        const osd = await execFileAsync('tesseract', [inFile, 'stdout', '--psm', '0'], {
          timeout: 20000,
          windowsHide: true,
        });
        const rot = String(osd.stdout || osd.stderr || '').match(/Rotate:\s*(\d+)/i);
        if (rot) orientationDegrees = Number(rot[1]);
        if (orientationDegrees && orientationDegrees !== 0) {
          warnings.push(`Detected image rotation ${orientationDegrees}° — OCR ran with orientation detection.`);
        }
      } catch {
        /* OSD optional */
      }
      await execFileAsync('tesseract', [inFile, outBase, '--psm', '6'], {
        timeout: 60000,
        windowsHide: true,
      });
      const text = await readFile(`${outBase}.txt`, 'utf8');
      let meanConfidence: number | null = null;
      try {
        await execFileAsync('tesseract', [inFile, `${outBase}-tsv`, '--psm', '6', 'tsv'], {
          timeout: 60000,
          windowsHide: true,
        });
        const tsv = await readFile(`${outBase}-tsv.tsv`, 'utf8');
        const confs = tsv
          .split(/\n/)
          .slice(1)
          .map((row) => Number(row.split('\t')[10]))
          .filter((n) => Number.isFinite(n) && n >= 0);
        if (confs.length) {
          meanConfidence = confs.reduce((a, b) => a + b, 0) / confs.length;
        }
      } catch {
        /* tsv optional */
      }
      if (!text.trim()) warnings.push('OCR returned no text — page flagged for review');
      if (meanConfidence != null && meanConfidence < 40) {
        warnings.push('Label photograph looks blurred or obstructed — confirm batch/expiry; values were not invented.');
      }
      return { text: text.trim(), warnings, meanConfidence, orientationDegrees };
    } catch (err) {
      return {
        text: '',
        warnings: [`OCR failed: ${err instanceof Error ? err.message : String(err)}`],
        meanConfidence: null,
      };
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  },
};

/** @deprecated Prefer localOcr.isAvailable() — CLI alone is not the full OCR surface. */
export async function isLocalOcrEnabled(): Promise<boolean> {
  return tesseractCliOcr.isAvailable();
}
