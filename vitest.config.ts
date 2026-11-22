import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // Later tasks synthesize CDK stacks, which is slow.
    testTimeout: 60000,
  },
})
