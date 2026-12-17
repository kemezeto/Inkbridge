import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const fromRoot = (path: string): string => fileURLToPath(new URL(path, import.meta.url))

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  resolve: {
    alias: [
      {
        find: /^@inkbridge\/protocol$/,
        replacement: fromRoot('./packages/protocol/src/index.ts'),
      },
      { find: /^@inkbridge\/core$/, replacement: fromRoot('./packages/core/src/index.ts') },
      { find: /^@inkbridge\/storage$/, replacement: fromRoot('./packages/storage/src/index.ts') },
      {
        find: /^@inkbridge\/agent-runtime$/,
        replacement: fromRoot('./packages/agent-runtime/src/index.ts'),
      },
      {
        find: /^@inkbridge\/workspace$/,
        replacement: fromRoot('./packages/workspace/src/index.ts'),
      },
      { find: /^@inkbridge\/access$/, replacement: fromRoot('./packages/access/src/index.ts') },
      {
        find: /^@inkbridge\/client-sdk$/,
        replacement: fromRoot('./packages/client-sdk/src/index.ts'),
      },
      { find: /^@inkbridge\/ui$/, replacement: fromRoot('./packages/ui/src/index.ts') },
      {
        find: /^@inkbridge\/adapter-acp$/,
        replacement: fromRoot('./packages/adapters/acp/src/index.ts'),
      },
      { find: /^@inkbridge\/testkit$/, replacement: fromRoot('./packages/testkit/src/index.ts') },
      { find: /^@inkbridge\/server$/, replacement: fromRoot('./apps/server/src/index.ts') },
    ],
  },
  test: {
    include: [
      'packages/**/*.test.ts',
      'packages/**/*.test.tsx',
      'apps/**/*.test.ts',
      'apps/**/*.test.tsx',
      'tests/**/*.test.ts',
    ],
    exclude: ['**/node_modules/**', '**/dist/**', 'spikes/**'],
    passWithNoTests: true,
  },
})
