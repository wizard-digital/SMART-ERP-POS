import { describe, expect, it } from '@jest/globals';
import { createCanvas } from '@napi-rs/canvas';
import { applyHomography, invert3, multiply3, type Matrix3 } from './homography.js';
import { boxToOriginal, cardinalRotationMatrix, preparePageForOcr } from './imageGeometry.js';
import { recognizeWords, uprightTextScore } from './ocrWords.js';

const W = 1000;
const H = 560;
const LINES = ['SUPPLIER INVOICE 5851', 'Description Qty Rate Amount', 'Salbutamol tablets 2 1000 2000', 'Dexamethasone 5 1900 9500', 'Cream ointment 5 2400 12000', 'GRAND TOTAL 23500'];

/** Upright page, plus the box of the word "GRAND" on it. */
function uprightPage() {
  const c = createCanvas(W, H);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#111';
  ctx.font = '30px sans-serif';
  let grand = { x0: 0, y0: 0, x1: 0, y1: 0 };
  LINES.forEach((t, i) => {
    const y = 70 + i * 80;
    ctx.fillText(t, 40, y);
    if (t.startsWith('GRAND')) grand = { x0: 40, y0: y - 24, x1: 40 + ctx.measureText('GRAND').width, y1: y };
  });
  return { canvas: c, grand };
}

/** The upright page turned clockwise by `deg` — what the camera captured. */
async function photographed(deg: 0 | 90 | 180 | 270) {
  const { canvas, grand } = uprightPage();
  const w = deg % 180 ? H : W;
  const h = deg % 180 ? W : H;
  const out = createCanvas(w, h);
  const ctx = out.getContext('2d');
  const M = cardinalRotationMatrix(deg, W, H);
  ctx.setTransform(M[0], M[3], M[1], M[4], M[2] + (deg === 90 || deg === 180 ? 1 : 0), M[5] + (deg === 180 || deg === 270 ? 1 : 0));
  ctx.drawImage(canvas, 0, 0);
  const c = { x: (grand.x0 + grand.x1) / 2, y: (grand.y0 + grand.y1) / 2 };
  return { png: await out.encode('png'), grandCentre: applyHomography(M, c.x, c.y) };
}

describe('homography', () => {
  it('inverse and composition round-trip', () => {
    const a: Matrix3 = [0.9, -0.1, 30, 0.12, 1.05, -12, 0.0001, 0.0002, 1];
    const b = cardinalRotationMatrix(90, 640, 480);
    const ab = multiply3(a, b);
    const back = multiply3(invert3(ab), ab);
    for (let i = 0; i < 9; i++) expect(back[i]).toBeCloseTo(i % 4 === 0 ? 1 : 0, 9);
    const p = applyHomography(b, 10, 20);
    expect(p).toEqual({ x: 479 - 20, y: 10 });
  });
});

describe('preparePageForOcr', () => {
  for (const deg of [0, 90, 180, 270] as const) {
    it(`page photographed turned ${deg}° comes back upright, and a word maps back to where it is on the photo`, async () => {
      const photo = await photographed(deg);
      const page = await preparePageForOcr(photo.png, { scorer: uprightTextScore });
      const expectedTurn = ((360 - deg) % 360) as 0 | 90 | 180 | 270;
      expect(page.rotationDegrees).toBe(expectedTurn);

      const words = await recognizeWords(page.png, { psm: '6' });
      const grand = words.find((w) => /^GRAND$/i.test(w.text));
      expect(grand).toBeDefined();
      const poly = boxToOriginal(page, grand!.box);
      const cx = poly.reduce((s, p) => s + p.x, 0) / 4;
      const cy = poly.reduce((s, p) => s + p.y, 0) / 4;
      expect(Math.hypot(cx - photo.grandCentre.x, cy - photo.grandCentre.y)).toBeLessThan(12);
    }, 120_000);
  }
});
