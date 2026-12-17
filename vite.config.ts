import { cloudflare } from '@cloudflare/vite-plugin'
import { paraglideVitePlugin } from '@inlang/paraglide-js'
import tailwindcss from '@tailwindcss/vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig(({ command }) => ({
  resolve: { tsconfigPaths: true },
  // Prebundle the server dependencies together so a cold SSR request doesn't
  // reload the Worker halfway through rendering with a second copy of React.
  environments: {
    ssr: {
      optimizeDeps: {
        include: [
          '@tanstack/react-query',
          '@tanstack/react-router-ssr-query',
          'cn',
          'lucide-react',
          'radix-ui',
          'sonner',
          '@better-auth/oauth-provider',
          '@better-auth/passkey',
          'better-auth',
          'better-auth/adapters/drizzle',
          'better-auth/plugins',
          'better-auth/tanstack-start',
          'drizzle-orm',
          'drizzle-orm/d1',
          'drizzle-orm/sqlite-core',
        ],
      },
    },
  },
  plugins: [
    cloudflare({
      viteEnvironment: { name: 'ssr' },
      // The bundled workerd rejects dates later than 2026-12-15 in local dev.
      config: command === 'serve' ? { compatibility_date: '2026-12-15' } : undefined,
    }),
    paraglideVitePlugin({
      project: './project.inlang',
      outdir: './src/paraglide',
      outputStructure: 'message-modules',
      emitTsDeclarations: true,
      strategy: ['cookie', 'preferredLanguage', 'baseLocale'],
    }),
    tailwindcss(),
    tanstackStart(),
    react(),
  ],
}))
