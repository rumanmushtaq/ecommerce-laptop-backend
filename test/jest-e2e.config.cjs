require('./vm-modules.cjs')

// End-to-end tests: test/**/*.e2e-spec.ts against the noctis_test database (run with --runInBand).
module.exports = {
  rootDir: require('node:path').resolve(__dirname, '..'),
  testEnvironment: 'node',
  roots: ['<rootDir>/test'],
  testRegex: '\\.e2e-spec\\.ts$',
  moduleFileExtensions: ['ts', 'js', 'json'],
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.json' }] },
  setupFiles: ['<rootDir>/test/setup-env.cjs'],
  testTimeout: 20000,
}
