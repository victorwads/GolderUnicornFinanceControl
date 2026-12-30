/**
 * The worker and its runtime are large and only needed by people who turned the search by
 * meaning on: the build keeps them apart, and the service worker stores them on first use.
 * Also imported by vite.config.ts.
 */
export const EMBEDDING_FILES_DIR = 'assets/embedding';
export const EMBEDDING_FILES_CACHE = 'embedding-runtime';
/** The worker, the runtime loader and the runtime binary of one version. */
export const EMBEDDING_FILES_COUNT = 3;
