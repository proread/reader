import { defineConfig } from 'vitest/config'
import { resolve } from 'path'

// Fast tests for the pure parts (parsers, locators, sidecar format, corpus
// tooling). UI flows stay in the Playwright scripts under e2e/.
export default defineConfig({
  resolve: { alias: { '@': resolve('src/renderer/src') } },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'resources/**/*.test.ts', 'e2e/fixtures/**/*.test.ts', 'e2e/helpers/**/*.test.ts'],
    testTimeout: 30_000,
  },
})
