export { clearSemanticSearch, getActiveSemanticSearch, SemanticCollection, SemanticSearch } from './semanticSearch';
export type { SemanticSearchOptions } from './semanticSearch';
export { DEFAULT_EMBEDDING_MODEL, deleteDownloadedModels, isModelDownloaded } from './models';
export { cosineSimilarity } from './hybridRanking';
export { deleteSemanticSearchData } from './vectorStore';
export type {
  Embedder,
  EmbeddingDevice,
  EmbeddingModelConfig,
  EmbeddingRole,
  ModelStatus,
  RankableDocument,
  RankedHit,
  SearchOptions,
  SearchResponse,
  SearchResult,
  SyncProgress,
  SyncReport,
  VectorStore,
} from './types';
