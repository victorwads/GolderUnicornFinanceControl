// @vitest-environment node
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import SemanticVectorsRepository, { deleteAllSemanticVectors } from './SemanticVectorsRepository';

const item = { namespace: 'entries', id: 'a', hash: 'hash-1', vector: new Float32Array([0.25, -0.5]) };
const databases = async () => (await indexedDB.databases()).map(({ name }) => name).sort();

beforeEach(async () => { await deleteAllSemanticVectors(); });

describe('SemanticVectorsRepository', () => {
  it('reads back what one model saved, by namespace, and removes it', async () => {
    const repository = new SemanticVectorsRepository('ana');
    await repository.save('model', [item, { ...item, namespace: 'categories' }]);
    await repository.save('old-model', [{ ...item, id: 'b' }]);
    expect(await repository.load('entries', 'model')).toEqual([item]);

    await repository.pruneOtherModels('model');
    expect(await repository.load('entries', 'old-model')).toEqual([]);
    await repository.remove('entries', ['a']);
    expect(await repository.load('entries', 'model')).toEqual([]);
    expect(await repository.load('categories', 'model')).toHaveLength(1);
  });

  it('never shows the vectors of one user to another', async () => {
    await new SemanticVectorsRepository('ana').save('model', [item]);
    expect(await new SemanticVectorsRepository('bia').load('entries', 'model')).toEqual([]);
  });

  it('discards the index that was encrypted', async () => {
    const old = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open('semantic-search:ana', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('vectors', { keyPath: ['namespace', 'id'] });
      request.onsuccess = () => resolve(request.result);
    });
    old.transaction('vectors', 'readwrite').objectStore('vectors').put({ namespace: 'entries', id: 'a', modelId: 'model' });
    old.close();

    expect(await new SemanticVectorsRepository('ana').load('entries', 'model')).toEqual([]);
  });

  it('deletes everything on logout and does not bring it back with a late write', async () => {
    const repository = new SemanticVectorsRepository('ana');
    await repository.save('model', [item]);
    await new SemanticVectorsRepository('bia').save('model', [item]);
    const late = repository.save('model', [{ ...item, id: 'late' }]);
    const destroyed = repository.destroy();
    await expect(late).rejects.toThrow();
    await destroyed;
    expect(await databases()).toEqual(['semantic-search:bia']);

    await deleteAllSemanticVectors();
    expect(await databases()).toEqual([]);
    // The repository can be used again, for example when the search is turned on again
    await repository.save('model', [item]);
    expect(await repository.load('entries', 'model')).toEqual([item]);
    repository.close();
  });
});
