import { defineConfig } from 'vite-plus';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
  pack: {
    entry: ['src/index.ts'],
    format: ['esm'],
    platform: 'neutral',
    sourcemap: true,
    dts: true,
    // Inline GLSL shader sources as text (tsdown `loader` compatibility).
    loader: {
      '.glsl': 'text',
    },
    deps: {
      // `maplibre-gl` is a peer dependency and must never be bundled.
      neverBundle: ['maplibre-gl'],
    },
  },
  lint: {
    plugins: ['typescript', 'import'],
    ignorePatterns: [
      'dist',
      'node_modules',
      'coverage',
      '*.config.ts',
      'example',
    ],
    options: {
      typeAware: true,
      typeCheck: true,
    },
    rules: {
      'no-console': ['error', { allow: ['error'] }],
      'no-debugger': 'error',
      eqeqeq: 'error',
      'no-var': 'error',
      'prefer-const': 'error',
      'typescript/no-explicit-any': 'warn',
      'typescript/no-unused-vars': 'error',
      'typescript/no-floating-promises': 'error',
      'typescript/no-unsafe-assignment': 'warn',
      'import/no-cycle': 'error',
      'import/no-duplicates': 'error',
    },
  },
  fmt: {
    printWidth: 80,
    semi: true,
    singleQuote: true,
    tabWidth: 2,
    trailingComma: 'all',
    bracketSpacing: true,
    arrowParens: 'always',
    endOfLine: 'lf',
    ignorePatterns: [
      'dist',
      'node_modules',
      'coverage',
      'pnpm-lock.yaml',
      '*.lock',
      'CHANGELOG.md',
      'jsr.json',
      'example',
    ],
  },
});
