// Stryker mutation gate scoped to lib.mjs (pure logic): unit tests run headless,
// no browser. index.mjs is covered by the e2e selftest (npm test), which is too
// slow to run per mutant.
export default {
  $schema: 'https://raw.githubusercontent.com/stryker-mutator/stryker-js/master/packages/api/schema/stryker-core.json',
  mutate: ['lib.mjs'],
  testRunner: 'vitest',
  // 'perTest' mis-maps coverage for this ESM+vitest setup (verified: full-suite
  // sandbox runs killed mutants it reported Survived); the suite is sub-second.
  coverageAnalysis: 'off',
  thresholds: { high: 90, low: 70, break: 70 },
  reporters: ['progress', 'html', 'json'],
  tempDirName: '.stryker-tmp',
  cleanTempDir: true,
};
