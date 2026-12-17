import cloudflare from '@cloudflare/oxlint-config'
import { defineConfig } from 'oxlint'

export default defineConfig({
  extends: [cloudflare],
  env: cloudflare.env,
  rules: {
    // Drizzle schemas and Paraglide messages both use namespace imports.
    'import/no-namespace': 'off',
    'typescript/array-type': ['error', { default: 'array' }],
    'unicorn/text-encoding-identifier-case': ['error', { withDash: true }],
  },
  ignorePatterns: [
    ...cloudflare.ignorePatterns,
    'worker-configuration.d.ts',
    'src/routeTree.gen.ts',
    'src/paraglide/**',
    'src/components/ui/**',
    '.agents/**',
    '.claude/**',
  ],
})
