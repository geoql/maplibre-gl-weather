const ignorePatterns = [
  /(?:^|\/)jsr\.json$/,
  /(?:^|\/)CHANGELOG\.md$/,
  /(?:^|\/)pnpm-lock\.yaml$/,
  /(?:^|\/)dist\//,
];

// `vp lint` from the root finds no files under `example/` (the demo has its own
// config and its own `vp lint src` gate in `build:demo`), so only the root
// sources are linted here. Formatting does cover the demo.
const lintIgnorePatterns = [
  ...ignorePatterns,
  /(?:^|\/)example\//,
  // `lint.ignorePatterns` in `vite.config.ts` excludes the config files, and
  // `vp lint` exits non-zero when every path it was handed is ignored.
  /\.config\.ts$/,
];

const isIgnored = (file) =>
  ignorePatterns.some((pattern) => pattern.test(file));

const isLintIgnored = (file) =>
  lintIgnorePatterns.some((pattern) => pattern.test(file));

export default {
  /** @param {string[]} files */
  '*.{js,ts}': (files) => {
    const filtered = files.filter((f) => !isLintIgnored(f));
    return filtered.length > 0
      ? [
          `vp lint --fix ${filtered.join(' ')}`,
          `vp fmt --write ${filtered.join(' ')}`,
        ]
      : [];
  },
  /** @param {string[]} files */
  '*.{json,jsonc,md,yml,yaml,css}': (files) => {
    const filtered = files.filter((f) => !isIgnored(f));
    return filtered.length > 0 ? [`vp fmt --write ${filtered.join(' ')}`] : [];
  },
};
