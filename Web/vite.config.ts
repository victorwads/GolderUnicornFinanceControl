import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { execSync } from 'child_process';
import { existsSync } from 'fs';
import { alias } from './configs/aliases';
import { viteStaticCopy } from 'vite-plugin-static-copy';
import { VitePWA } from 'vite-plugin-pwa';
import manifest from './assets/manifest.json';
import { EMBEDDING_FILES_CACHE, EMBEDDING_FILES_COUNT, EMBEDDING_FILES_DIR } from './src/features/semantic-search/models/offlineFiles';
// import Checker from 'vite-plugin-checker'

const rootDir = dirname(fileURLToPath(import.meta.url));
const siteResourcesDir = resolve(rootDir, '../Site/resources');
const assetsDir = resolve(rootDir, './assets');
/** Only used online, by people with their own key: not worth precaching for everyone. */
const ANTHROPIC_FILES_DIR = 'assets/anthropic';

function hasGitBinary(): boolean {
  try { execSync('git --version', { stdio: 'ignore' }); return true; } catch { return false; }
}

const appVersion = (() => {
  try {
    if (!hasGitBinary()) return process.env.npm_package_version ?? '0.0.0';

    return (
      new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + '-' + 
      execSync('git rev-parse --short HEAD', { cwd: rootDir }).toString().trim()
    );
  } catch (error) {
    console.warn('Unable to read git commit hash for version:', error);
    return process.env.npm_package_version ?? '0.0.0';
  }
})();

export default defineConfig({
  plugins: [
    react(),
    // Checker({ typescript: true }),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['assets/logo.png'],
      manifest,
      manifestFilename: 'manifest.json',
      workbox: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg,json,webp,woff,woff2}'],
        cleanupOutdatedCaches: true,
        navigateFallback: 'index.html',
        // Firebase answers these paths on this same domain, including the sign-in popup.
        navigateFallbackDenylist: [/^\/__\//, /^\/emulator\//],
        maximumFileSizeToCacheInBytes: 10 * 1024 * 1024, // Example: increase to 10 MiB
        globIgnores: [`${ANTHROPIC_FILES_DIR}/**`, `${EMBEDDING_FILES_DIR}/**`],
        // So that the search by meaning still opens offline. The names have hashes, and the
        // limit of entries removes the files of the previous version.
        runtimeCaching: [{
          urlPattern: new RegExp(`/${EMBEDDING_FILES_DIR}/`),
          handler: 'CacheFirst',
          options: {
            cacheName: EMBEDDING_FILES_CACHE,
            expiration: { maxEntries: EMBEDDING_FILES_COUNT },
            cacheableResponse: { statuses: [200] },
          },
        }],
      },
      devOptions: {
        enabled: true
      }
    }),
    viteStaticCopy({
      targets: [
        ...(existsSync(siteResourcesDir) ? [{ src: siteResourcesDir, dest: './' }] : []),
        ...(existsSync(assetsDir) ? [{ src: assetsDir, dest: './' }] : []),
      ],
    }),
  ],
  build: {
    rollupOptions: {
      output: {
        chunkFileNames: ({ moduleIds }) => moduleIds.some((id) => id.includes('/node_modules/@anthropic-ai/'))
          ? `${ANTHROPIC_FILES_DIR}/[name]-[hash].js`
          : 'assets/[name]-[hash].js',
      },
    },
  },
  worker: {
    rollupOptions: {
      output: {
        entryFileNames: `${EMBEDDING_FILES_DIR}/[name]-[hash].js`,
        assetFileNames: `${EMBEDDING_FILES_DIR}/[name]-[hash][extname]`,
      },
    },
  },
  server: {
    open: false,
    port: 3000,
    allowedHosts: ['web', 'localhost'],
  },
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
  },
  resolve: { alias },
});
