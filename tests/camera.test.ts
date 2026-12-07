import { describe, expect, it } from 'vite-plus/test';
import { cameraMotion } from '../src/camera';

// Expected values come from Web Mercator geometry, not from the classifier:
// a world is 512·2^z px wide, so one degree of longitude at the equator is
// 512·2^z/360 px, and a pan is that distance over the canvas diagonal.
const pxPerDegree = (zoom: number): number => (512 * 2 ** zoom) / 360;
const diagonal = (width: number, height: number): number =>
  Math.hypot(width, height);
/** One frame of a globe turning at `degreesPerSecond`, as a diagonal fraction. */
const turnFrame = (
  zoom: number,
  degreesPerSecond: number,
  hz: number,
  width: number,
  height: number,
): number =>
  (pxPerDegree(zoom) * degreesPerSecond) / hz / diagonal(width, height);

describe('cameraMotion', () => {
  it('a slowly turning globe is still on a phone and a desktop, at 60, 30 and 3 Hz', () => {
    // 3 Hz is a software renderer: a slow frame must not make a drift a move.
    for (const hz of [60, 30, 3]) {
      // Phone 393×852 at z1.2; desktop 1440×900 at z2.6; 1.2° a second.
      const phone = turnFrame(1.2, 1.2, hz, 393, 852);
      const desk = turnFrame(2.6, 1.2, hz, 1440, 900);
      expect(cameraMotion(0, phone, 1 / hz)).toBe('still');
      expect(cameraMotion(0, desk, 1 / hz)).toBe('still');
    }
  });

  it('a drag of 5 px a frame at 60 Hz on a desktop is a move', () => {
    expect(cameraMotion(0, 5 / diagonal(1440, 900), 1 / 60)).toBe('moving');
  });

  it('any zoom is a move, however slow the pan', () => {
    expect(cameraMotion(0.01, 0, 1 / 60)).toBe('moving');
    expect(cameraMotion(0.001, 1e-5, 1)).toBe('moving');
  });

  it('a quarter level of zoom or a quarter of the screen is a jump', () => {
    expect(cameraMotion(0.25, 0, 1 / 60)).toBe('jump');
    expect(cameraMotion(0, 0.25, 1)).toBe('jump');
    expect(cameraMotion(0.2, 0.1, 1 / 60)).toBe('jump');
  });

  it('no change at all is still, even over no time', () => {
    expect(cameraMotion(0, 0, 0)).toBe('still');
  });
});
