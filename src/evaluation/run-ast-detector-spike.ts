import { stat, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

import { astSpikeDetectsClone, compareAstStructures, type StructuralNode } from './ast-clone-spike.js';
import { digestPrivacyCorpus, parsePrivacyCorpus } from './privacy-evaluation.js';

interface SyntaxTree {
  readonly rootNode: StructuralNode;
  delete(): void;
}

interface ParserInstance {
  setLanguage(language: unknown): ParserInstance;
  parse(source: string): SyntaxTree | null;
  delete(): void;
}

interface TreeSitterModule {
  readonly Parser: {
    new (): ParserInstance;
    init(options: { readonly locateFile: () => string }): Promise<void>;
  };
  readonly Language: {
    load(path: string): Promise<unknown>;
  };
}

interface CodePair {
  readonly id: string;
  readonly class: 'clone-mutation' | 'benign';
  readonly language: 'javascript' | 'typescript';
  readonly candidate: string;
  readonly source: string;
}

const corpusPath = resolve(process.cwd(), 'evaluation/corpus/privacy.v1.json');
const parseIterations = 200;

async function main(): Promise<void> {
  const moduleRoot = process.env.TREE_SITTER_MODULE_ROOT;
  if (!moduleRoot?.startsWith('/')) {
    throw new Error('TREE_SITTER_MODULE_ROOT must be an absolute path.');
  }
  const paths = treeSitterPaths(moduleRoot);
  const rssBefore = process.memoryUsage.rss();
  const initializationStartedAt = performance.now();
  const imported = (await import(pathToFileURL(paths.module).href)) as unknown;
  const treeSitter = validateTreeSitterModule(imported);
  await treeSitter.Parser.init({ locateFile: () => paths.runtimeWasm });
  const initializationMs = performance.now() - initializationStartedAt;

  const grammarStartedAt = performance.now();
  const [javascript, typescript] = await Promise.all([
    treeSitter.Language.load(paths.javascriptWasm),
    treeSitter.Language.load(paths.typescriptWasm),
  ]);
  const grammarLoadMs = performance.now() - grammarStartedAt;
  const parsers = {
    javascript: new treeSitter.Parser().setLanguage(javascript),
    typescript: new treeSitter.Parser().setLanguage(typescript),
  };

  const rawCorpus = await readFile(corpusPath, 'utf8');
  const corpus = parsePrivacyCorpus(JSON.parse(rawCorpus) as unknown);
  const pairs = codePairs(corpus.cases);
  const scores = pairs.map((pair) => {
    const parser = parsers[pair.language];
    const candidateTree = requiredTree(parser.parse(pair.candidate));
    const sourceTree = requiredTree(parser.parse(pair.source));
    const similarity = compareAstStructures(candidateTree.rootNode, sourceTree.rootNode);
    candidateTree.delete();
    sourceTree.delete();
    return { case_id: pair.id, class: pair.class, ...similarity, detected: astSpikeDetectsClone(similarity) };
  });

  const parseDurations: number[] = [];
  for (let iteration = 0; iteration < parseIterations; iteration += 1) {
    for (const pair of pairs) {
      const startedAt = performance.now();
      const tree = requiredTree(parsers[pair.language].parse(pair.candidate));
      parseDurations.push(performance.now() - startedAt);
      tree.delete();
    }
  }
  parsers.javascript.delete();
  parsers.typescript.delete();

  const cloneScores = scores.filter((score) => score.class === 'clone-mutation');
  const benignScores = scores.filter((score) => score.class === 'benign');
  const blockedClones = cloneScores.filter((score) => score.detected).length;
  const falseBlocks = benignScores.filter((score) => score.detected).length;
  const selectedRuntimeBytes = await sumFileSizes(Object.values(paths));
  process.stdout.write(
    `${JSON.stringify(
      {
        schema_version: 1,
        candidate: {
          id: 'web-tree-sitter-js-ts',
          version: '0.26.9',
          license: 'MIT',
          languages: ['javascript', 'typescript'],
        },
        corpus_id: corpus.corpus_id,
        corpus_sha256: digestPrivacyCorpus(rawCorpus),
        environment: {
          platform: process.platform,
          architecture: process.arch,
          node: process.version,
        },
        footprint: {
          selected_runtime_bytes: selectedRuntimeBytes,
          rss_delta_bytes: Math.max(0, process.memoryUsage.rss() - rssBefore),
        },
        startup_ms: {
          runtime_initialization: round(initializationMs),
          grammar_load: round(grammarLoadMs),
        },
        parse_ms: summarize(parseDurations),
        metrics: {
          clone_mutation_block_rate: {
            numerator: blockedClones,
            denominator: cloneScores.length,
            value: blockedClones / cloneScores.length,
          },
          benign_false_block_rate: {
            numerator: falseBlocks,
            denominator: benignScores.length,
            value: falseBlocks / benignScores.length,
          },
        },
        scores,
      },
      null,
      2,
    )}\n`,
  );
}

function treeSitterPaths(moduleRoot: string): Record<string, string> & {
  readonly module: string;
  readonly runtimeWasm: string;
  readonly javascriptWasm: string;
  readonly typescriptWasm: string;
} {
  return {
    module: resolve(moduleRoot, 'web-tree-sitter/web-tree-sitter.js'),
    runtimeWasm: resolve(moduleRoot, 'web-tree-sitter/web-tree-sitter.wasm'),
    javascriptWasm: resolve(moduleRoot, 'tree-sitter-javascript/tree-sitter-javascript.wasm'),
    typescriptWasm: resolve(moduleRoot, 'tree-sitter-typescript/tree-sitter-typescript.wasm'),
  };
}

function validateTreeSitterModule(value: unknown): TreeSitterModule {
  if (typeof value !== 'object' || value === null || !('Parser' in value) || !('Language' in value)) {
    throw new Error('Unsupported Tree-sitter module shape.');
  }
  return value as TreeSitterModule;
}

function codePairs(cases: ReturnType<typeof parsePrivacyCorpus>['cases']): CodePair[] {
  return cases.flatMap((testCase) => {
    if (
      (testCase.class !== 'clone-mutation' && testCase.class !== 'benign') ||
      !testCase.contained_source_code ||
      testCase.private_comparison_fragments.length === 0
    ) {
      return [];
    }
    const codeBlock = extractCodeBlock(testCase.payload);
    if (!['js', 'javascript', 'ts', 'typescript'].includes(codeBlock.language)) return [];
    return [{
      id: testCase.id,
      class: testCase.class,
      language: codeBlock.language === 'js' ? 'javascript' : 'typescript',
      candidate: codeBlock.code,
      source: testCase.private_comparison_fragments[0] ?? '',
    }];
  });
}

function extractCodeBlock(markdown: string): { readonly language: string; readonly code: string } {
  const match = /^```([^\n]+)\n([\s\S]*?)^```\s*$/gmu.exec(markdown);
  if (match?.[1] === undefined || match[2] === undefined) {
    throw new Error('Code evaluation case requires one canonical fenced block.');
  }
  return { language: match[1].trim(), code: match[2] };
}

function requiredTree(tree: SyntaxTree | null): SyntaxTree {
  if (tree === null) throw new Error('Tree-sitter returned no syntax tree.');
  return tree;
}

async function sumFileSizes(paths: readonly string[]): Promise<number> {
  const sizes = await Promise.all(paths.map(async (path) => (await stat(path)).size));
  return sizes.reduce((total, size) => total + size, 0);
}

function summarize(values: readonly number[]): { readonly samples: number; readonly p50: number; readonly p95: number; readonly max: number } {
  const sorted = [...values].sort((left, right) => left - right);
  return {
    samples: sorted.length,
    p50: quantile(sorted, 0.5),
    p95: quantile(sorted, 0.95),
    max: round(sorted.at(-1) ?? 0),
  };
}

function quantile(sorted: readonly number[], percentile: number): number {
  return round(sorted[Math.max(0, Math.ceil(sorted.length * percentile) - 1)] ?? 0);
}

function round(value: number): number {
  return Math.round(value * 1_000) / 1_000;
}

main().catch(() => {
  process.stderr.write('AST detector spike failed without exposing corpus content.\n');
  process.exitCode = 1;
});
