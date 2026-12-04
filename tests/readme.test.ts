import { readFileSync, readdirSync } from 'node:fs';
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
  it('names no private product, internal host or store', () => {
    // A bare product name is the class of leak this repo actually had; the
    // suffixes alone would have missed it.
    expect(readme).not.toMatch(/\bgeolith\b/i);
    expect(readme).not.toMatch(
      /geolith\.app|console\.geolith|workers\.dev|\bbucket\b|\br2\b/i,
    );
  });
});

describe('source contract', () => {
  it('carries no private product name in src/', () => {
    const root = new URL('../src', import.meta.url);
    const files = readdirSync(root, { recursive: true })
      .map((entry) => String(entry))
      .filter((entry) => /\.(ts|glsl)$/.test(entry));
    expect(files.length).toBeGreaterThan(5);
    for (const file of files) {
      const text = readFileSync(
        new URL(`../src/${file}`, import.meta.url),
        'utf8',
      );
      expect(text, file).not.toMatch(/\bgeolith\b/i);
    }
  });
});
