module.exports = {
  testEnvironment: 'node',
  testMatch: ['<rootDir>/tests/**/*.test.ts'],
  transform: { '^.+\\.tsx?$': '<rootDir>/scripts/jest-transform.cjs' },
  collectCoverageFrom: [
    'src/**/*.ts', 'actions/**/*.ts',
    '!src/commerce-*/**', '!**/.generated/**', '!src/**/*.d.ts'
  ],
  // Measured baseline after widening coverage to all source (lines 94.3%, branches 85.2%).
  coverageThreshold: { global: { lines: 93, statements: 89, functions: 92, branches: 84 } },
  clearMocks: true
}
