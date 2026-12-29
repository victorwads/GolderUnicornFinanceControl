import react from '@vitejs/plugin-react';
import { dirname } from 'path';
import { fileURLToPath } from 'url';
import { defineConfig } from 'vite';
import { alias } from '../../../configs/aliases';

/** Build de produção da página, para medir React sem o modo de desenvolvimento. `dist` é temporário. */
export default defineConfig({
  root: dirname(fileURLToPath(import.meta.url)),
  base: './',
  publicDir: false,
  plugins: [react()],
  resolve: { alias },
  worker: { format: 'es' },
  build: { outDir: 'dist', emptyOutDir: true, target: 'esnext', chunkSizeWarningLimit: 10000 },
});
