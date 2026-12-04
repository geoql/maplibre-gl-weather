import { describe, expect, it } from 'vite-plus/test';
import { globeProgramSource, projectionUniforms } from '../src/projection';

describe('globe projection plumbing', () => {
  it('puts #version 300 es before the MapLibre prelude, never after', () => {
    const { vertex } = globeProgramSource('globe', '// prelude');
    expect(vertex.indexOf('#version 300 es')).toBe(0);
    expect(vertex.indexOf('// prelude')).toBeGreaterThan(0);
  });
  it('calls projectTile, not the mercator-only mainMatrix', () => {
    const { vertex } = globeProgramSource('globe');
    expect(vertex).toContain('projectTile(');
    expect(vertex).not.toContain('mainMatrix');
  });
  it('does not redeclare the prelude `s PI', () => {
    expect(globeProgramSource('globe').vertex).not.toMatch(
      /const\s+float\s+PI\s*=/,
    );
  });
  it('is one program per variant, and the two variants differ', () => {
    expect(globeProgramSource('globe').vertex).not.toBe(
      globeProgramSource('mercator').vertex,
    );
  });
  it('passes the projection matrix the globe gives, not a mercator MVP', () => {
    const p = new Float32Array(16).fill(2);
    const out = projectionUniforms({
      projectionMatrix: p,
      modelViewProjectionMatrix: new Float32Array(16),
    });
    expect([...out.uMatrix]).toEqual([...p]);
    expect(out.uProjection).toBe(1);
  });
  it('falls back to the model-view projection when no projection matrix is given', () => {
    const mvp = new Float32Array(16).fill(3);
    const out = projectionUniforms({ modelViewProjectionMatrix: mvp });
    expect([...out.uMatrix]).toEqual([...mvp]);
    expect(out.uProjection).toBe(0);
  });
});
