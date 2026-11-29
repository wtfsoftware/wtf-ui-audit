export default {
  test: {
    include: ['tests/**/*.test.mjs'],
    // .stryker-tmp copies tests next to mutants; vitest must not run the copies twice
    exclude: ['**/node_modules/**', '.stryker-tmp/**'],
  },
};
