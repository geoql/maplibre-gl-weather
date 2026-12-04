import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vite-plus/test';

const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');

describe('README contract', () => {
  it('names every export a consumer calls', () => {
    for (const name of [
      'decodeGrid',
      'WeatherFieldLayer',
      'WindParticleLayer',
    ]) {
      expect(readme).toContain(name);
    }
  });
  it('names the two MapLibre requirements', () => {
    expect(readme).toContain("projection: 'globe'");
    expect(readme).toContain('WebGL2');
  });
  it('names no private internal host or store', () => {
    expect(readme).not.toMatch(
      /geolith\.app|geolith\/cloud|console\.geolith|r2|bucket/i,
    );
  });
});
