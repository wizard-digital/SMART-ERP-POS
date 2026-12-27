import { describe, expect, it } from '@jest/globals';
import { opencv } from './opencvRuntime.js';
import { openLineKernels } from './imageVariants.js';

describe('openLineKernels', () => {
  it('keeps long lines, removes short printed marks, and agrees with OpenCV inside the image', async () => {
    const cv = await opencv();
    const w = 240, h = 160;
    const ink = cv.Mat.zeros(h, w, cv.CV_8U);
    const out = cv.Mat.zeros(h, w, cv.CV_8U);
    const expected = cv.Mat.zeros(h, w, cv.CV_8U);
    const opened = new cv.Mat();
    const kernels: any[] = [];
    try {
      cv.line(ink, new cv.Point(0, 30), new cv.Point(w - 1, 30), new cv.Scalar(255), 2);
      cv.line(ink, new cv.Point(20, 80), new cv.Point(220, 120), new cv.Scalar(255), 3);
      cv.rectangle(ink, new cv.Point(100, 50), new cv.Point(105, 65), new cv.Scalar(255), -1);
      for (const angle of [-12, 0, 12]) {
        const rad = (angle * Math.PI) / 180;
        const kw = Math.max(1, Math.round(Math.abs(Math.cos(rad)) * 40));
        const kh = Math.max(1, Math.round(Math.abs(Math.sin(rad)) * 40));
        const k = cv.Mat.zeros(kh, kw, cv.CV_8U);
        cv.line(k, new cv.Point(0, angle >= 0 ? 0 : kh - 1), new cv.Point(kw - 1, angle >= 0 ? kh - 1 : 0), new cv.Scalar(1), 1);
        kernels.push(k);
        cv.morphologyEx(ink, opened, cv.MORPH_OPEN, k);
        cv.bitwise_or(expected, opened, expected);
      }
      openLineKernels(ink, out, kernels);
      let interiorDiff = 0;
      let horizontalOutsideInk = 0;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = y * w + x;
          if (y < 70 && out.data[i] && !ink.data[i]) horizontalOutsideInk++;
          if (x >= 40 && x < w - 40 && y >= 10 && y < h - 10 && out.data[i] !== expected.data[i]) interiorDiff++;
        }
      }
      expect(horizontalOutsideInk).toBe(0);
      expect(interiorDiff).toBe(0);
      expect(out.data[30 * w + 120]).toBe(255);
      expect(out.data[55 * w + 102]).toBe(0);
      const first = new Uint8Array(out.data);
      out.setTo(new cv.Scalar(0));
      openLineKernels(ink, out, kernels);
      expect(new Uint8Array(out.data)).toEqual(first);
    } finally {
      for (const m of [ink, out, expected, opened, ...kernels]) m.delete();
    }
  });
});
