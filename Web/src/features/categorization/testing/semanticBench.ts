// Measures what the semantic scorer adds to rules and history, on synthetic data.
// Uses the model files that semantic-search/bench/node-bench.mjs already downloaded.
// Run: docker compose exec -T web npx tsx src/features/categorization/testing/semanticBench.ts
import { readFile } from 'node:fs/promises';
import { Tokenizer } from '@huggingface/tokenizers';
import * as ort from 'onnxruntime-web';
import { benchDocuments } from '../../semantic-search/bench/dataset';
import { CategorySuggestionEngine } from '../domain/CategorySuggestionEngine';
import type { CategorySuggestion } from '../domain/types';
import { createEmbedderCategoryScorer, type TextEmbedder } from '../infra/embedderCategoryScorer';
import { evaluate, evaluateRulesAndHistory, type EvaluationReport } from './evaluate';
import { heldOutCases, syntheticCategories, syntheticHistory, type HeldOutCase } from './syntheticData';

const cacheDir = process.env.BENCH_CACHE ?? '/root/embed-bench';
const repo = 'hotchpotch__bekko-embedding-v1-a8m__';

async function loadEmbedder(): Promise<TextEmbedder> {
  const read = (file: string) => readFile(`${cacheDir}/${repo}${file}`);
  const [onnx, tokenizerJson, tokenizerConfig] = await Promise.all(['onnx__model.onnx', 'tokenizer.json', 'tokenizer_config.json'].map(read));
  const tokenizer = new Tokenizer(JSON.parse(tokenizerJson.toString()), JSON.parse(tokenizerConfig.toString()));
  ort.env.wasm.numThreads = 1;
  const session = await ort.InferenceSession.create(new Uint8Array(onnx), { executionProviders: ['wasm'] });

  async function embedOne(text: string): Promise<Float32Array> {
    const { ids } = tokenizer.encode(text);
    const tensor = (values: number[]) => new ort.Tensor('int64', BigInt64Array.from(values, BigInt), [1, ids.length]);
    const byName: Record<string, ort.Tensor> = {
      input_ids: tensor(ids), attention_mask: tensor(ids.map(() => 1)), token_type_ids: tensor(ids.map(() => 0)),
    };
    const outputs = await session.run(Object.fromEntries(session.inputNames.map((name) => [name, byName[name]])));
    const output = outputs.last_hidden_state ?? outputs[session.outputNames[0]];
    const size = output.dims[output.dims.length - 1];
    const values = output.data as Float32Array;
    const vector = new Float32Array(size);
    for (let i = 0; i < values.length; i += 1) vector[i % size] += values[i];
    const norm = Math.hypot(...vector);
    return vector.map((value) => value / norm);
  }

  return {
    modelId: 'bekko-a8m-node',
    async embed(texts) {
      const vectors: Float32Array[] = [];
      for (const text of texts) vectors.push(await embedOne(text));
      return vectors;
    },
  };
}

const otherAuthorNames = [...new Set(benchDocuments.map(({ category }) => category))];
const otherAuthorCases = benchDocuments.map(({ description, category }): HeldOutCase => ({ description, expected: category, group: 'new merchant' }));
const scenarios = [
  { name: 'held-out, with history', categories: syntheticCategories, history: syntheticHistory, cases: heldOutCases },
  { name: 'held-out, no history', categories: syntheticCategories, history: [], cases: heldOutCases },
  { name: 'set written by another agent, no history', categories: otherAuthorNames.map((name) => ({ id: name, name })), history: [], cases: otherAuthorCases },
];

function print(name: string, report: EvaluationReport) {
  const { misses, ...numbers } = report;
  console.log(name, JSON.stringify(numbers));
  for (const miss of misses) console.log('  ', miss);
}

const embedder = await loadEmbedder();
for (const { name, categories, history, cases } of scenarios) {
  const engine = new CategorySuggestionEngine({ categories, history, semanticScorer: createEmbedderCategoryScorer(() => embedder) });
  print(name + ' | rules and history', evaluateRulesAndHistory(engine, cases));
  const answers = new Map<HeldOutCase, CategorySuggestion | null>();
  for (const item of cases) {
    const base = engine.suggest(item);
    answers.set(item, base?.shouldAutoFill ? base : await engine.suggestWithSemantics(item));
  }
  print(name + ' | plus semantic', evaluate(cases, (item) => answers.get(item) ?? null));
}
