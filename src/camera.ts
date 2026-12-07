/**
 * How the camera moved between two frames, as the particle layer needs it.
 *
 * Particles are drawn into a screen-space trail buffer, and they are seeded in
 * the view they were born in. A real move (a drag, a zoom) makes both stale; a
 * slow drift does not, and must not, or a globe that turns slowly on its own
 * never shows a trail at all: every frame would clear it.
 */

/**
 * A camera change this large, in zoom levels plus canvas diagonals, reseeds
 * every particle at once: a zoom of more than a quarter level, or a pan of a
 * quarter of the canvas.
 */
export const RESEED_JUMP = 0.25;

/**
 * A pan slower than this, in canvas diagonals per second, with no zoom,
 * bearing or pitch change, is a drift: trails and particles are kept.
 *
 * It is a speed, not a step per frame, so a slow frame (a software renderer
 * draws a few a second) does not turn a drift into a move. Fixed from the
 * slowest motion a host makes on its own: a globe turning at 1.2° of
 * longitude a second moves 512·2^z/360 px per degree at the equator, so at
 * z1.2 on a 393×852 phone and z2.6 on a 1440×900 desktop it pans 0.004 and
 * 0.006 of the diagonal a second. 0.06 keeps ten times that headroom and stays
 * under a finger or mouse drag of 5 px a frame at 60 Hz (0.18 a second).
 */
export const SLOW_PAN_PER_SECOND = 0.06;

/** The shortest frame the speed is taken over, so a burst cannot divide by 0. */
const MIN_FRAME_SECONDS = 1 / 240;

/** A zoom change smaller than this, in levels, is float noise, not a zoom. */
const ZOOM_EPSILON = 1e-6;

/** `still` keeps everything, `moving` refreshes in steps, `jump` at once. */
export type CameraMotion = 'still' | 'moving' | 'jump';

/**
 * Classify one frame's camera change.
 *
 * @param zoomDelta - Absolute zoom change since the last frame, in levels.
 * @param panFraction - Screen distance the centre moved, over the canvas diagonal.
 * @param seconds - Time since the last frame.
 */
export function cameraMotion(
  zoomDelta: number,
  panFraction: number,
  seconds: number,
): CameraMotion {
  if (zoomDelta + panFraction >= RESEED_JUMP) return 'jump';
  if (zoomDelta > ZOOM_EPSILON) return 'moving';
  const speed = panFraction / Math.max(seconds, MIN_FRAME_SECONDS);
  return speed >= SLOW_PAN_PER_SECOND ? 'moving' : 'still';
}
