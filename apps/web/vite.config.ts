import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/**
 * Each @lobehub/icons brand module bundles its avatar, wordmark and combined logo with the plain icon; the avatar and
 * combined logo also pull in antd through @lobehub/ui. The app draws only the plain and coloured icons, so each brand
 * module is reduced to those two, which keeps the icon chunk small and leaves @lobehub/ui out.
 */
function lobeIconsPlainOnly(): Plugin {
  const brandModule = /[\\/]@lobehub[\\/]icons[\\/]es[\\/](?!features[\\/])[^\\/]+[\\/]index\.mjs$/;
  // The provider mappings define a few combined logos inline, drawn by this component.
  const combinedLogo = /[\\/]@lobehub[\\/]icons[\\/]es[\\/]features[\\/]ProviderCombine[\\/]Combine\.mjs$/;
  return {
    name: 'lobe-icons-plain-only',
    enforce: 'pre',
    load(rawId) {
      const id = rawId.split('?')[0]!;
      if (combinedLogo.test(id)) return 'export default function Combine() { return null; }';
      if (!brandModule.test(id)) return null;
      const components = join(dirname(id), 'components');
      if (!existsSync(join(components, 'Mono.mjs'))) return null;
      const color = existsSync(join(components, 'Color.mjs'));
      return [
        'import Icon from "./components/Mono.mjs";',
        ...(color ? ['import Color from "./components/Color.mjs";', 'Icon.Color = Color;'] : []),
        'export default Icon;',
      ].join('\n');
    },
  };
}

export default defineConfig({
  plugins: [lobeIconsPlainOnly(), react(), tailwindcss()],
  // Dev pre-bundling would skip the plugin above and reach @lobehub/ui.
  optimizeDeps: { exclude: ['@lobehub/icons'] },
  resolve: {
    alias: {
      '@': new URL('./src', import.meta.url).pathname,
    },
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3000',
        changeOrigin: true,
      },
      // External Agents (F1.5): the MCP endpoint and OAuth discovery documents sit outside /api.
      '^/(mcp|\\.well-known/oauth-.*)$': {
        target: 'http://127.0.0.1:3000',
        changeOrigin: true,
      },
    },
  },
});
