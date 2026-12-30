import { configDefaults, defineConfig } from 'vitest/config';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { alias } from './configs/aliases';

const rootDir = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  test: {
    environment: 'jsdom',
    globals: true,
    // .dev holds local working copies, ignored by Git.
    exclude: [...configDefaults.exclude, '**/.dev/**'],
    setupFiles: './configs/vitest.setup.ts',
  },
  resolve: { alias },
});
