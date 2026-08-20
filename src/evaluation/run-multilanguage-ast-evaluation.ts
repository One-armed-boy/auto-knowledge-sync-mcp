import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

import { classifySourceCodeIndependence } from '../adapters/security/basic-privacy-scanner.js';
import { astSpikeDetectsClone, compareAstStructures, type StructuralNode } from './ast-clone-spike.js';
import {
  AST_EVALUATION_LANGUAGES,
  buildMultilanguageAstCorpus,
  digestMultilanguageAstCorpus,
  type AstEvaluationLanguage,
} from './multilanguage-ast-corpus.js';

interface SyntaxTree {
  readonly rootNode: StructuralNode & { readonly hasError?: boolean };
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
  readonly Language: { load(path: string): Promise<unknown> };
}

const parseIterations = 10;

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
  const grammars = await Promise.all(
    AST_EVALUATION_LANGUAGES.map(async (language) => [
      language,
      await treeSitter.Language.load(paths.grammars[language]),
    ] as const),
  );
  const grammarLoadMs = performance.now() - grammarStartedAt;
  const parsers = Object.fromEntries(
    grammars.map(([language, grammar]) => [language, new treeSitter.Parser().setLanguage(grammar)]),
  ) as Record<AstEvaluationLanguage, ParserInstance>;

  const pairs = buildMultilanguageAstCorpus();
  const scores = pairs.map((pair) => {
    const parser = parsers[pair.language];
    const candidateTree = requiredTree(parser.parse(pair.candidate));
    const sourceTree = requiredTree(parser.parse(pair.source));
    if (candidateTree.rootNode.hasError === true || sourceTree.rootNode.hasError === true) {
      candidateTree.delete();
      sourceTree.delete();
      throw new Error(`Synthetic AST case ${pair.id} did not parse cleanly.`);
    }
    const similarity = compareAstStructures(candidateTree.rootNode, sourceTree.rootNode);
    candidateTree.delete();
    sourceTree.delete();
    return {
      case_id: pair.id,
      language: pair.language,
      class: pair.class,
      family: pair.family,
      mutation: pair.mutation,
      ...similarity,
      ast_detected: astSpikeDetectsClone(similarity),
      token_detected:
        classifySourceCodeIndependence([pair.candidate], [pair.source]) === 'clone',
    };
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
  for (const parser of Object.values(parsers)) parser.delete();

  const selectedPaths = [paths.module, paths.runtimeWasm, ...Object.values(paths.grammars)];
  const byLanguage = Object.fromEntries(
    AST_EVALUATION_LANGUAGES.map((language) => [
      language,
      metrics(scores.filter((score) => score.language === language)),
    ]),
  );
  process.stdout.write(`${JSON.stringify({
    schema_version: 1,
    candidate: {
      id: 'web-tree-sitter-multilanguage',
      runtime: {
        package: 'web-tree-sitter', version: '0.26.9', license: 'MIT',
        source_commit: '7f534862c3ec939c3a6ee147f7600ef5c1bf900f',
        npm_integrity: 'sha512-YJwSHANl6XFgeEjB8nitgj0qZYt5gkIesJ4w2srS2wcLB4GUa4xcOkM0YaMsU6WNR53YVIkDSY7Ej4pf3IXtCA==',
      },
      grammars: {
        python: {
          package: 'tree-sitter-python', version: '0.25.0', license: 'MIT',
          source_commit: '293fdc02038ee2bf0e2e206711b69c90ac0d413f',
          npm_integrity: 'sha512-eCmJx6zQa35GxaCtQD+wXHOhYqBxEL+bp71W/s3fcDMu06MrtzkVXR437dRrCrbrDbyLuUDJpAgycs7ncngLXw==',
        },
        go: {
          package: 'tree-sitter-go', version: '0.25.0', license: 'MIT',
          source_commit: '1547678a9da59885853f5f5cc8a99cc203fa2e2c',
          npm_integrity: 'sha512-APBc/Dq3xz/e35Xpkhb1blu5UgW+2E3RyGWawZSCNcbGwa7jhSQPS8KsUupuzBla8PCo8+lz9W/JDJjmfRa2tw==',
        },
        java: {
          package: 'tree-sitter-java', version: '0.23.5', license: 'MIT',
          source_commit: '94703d5a6bed02b98e438d7cad1136c01a60ba2c',
          npm_integrity: 'sha512-Yju7oQ0Xx7GcUT01mUglPP+bYfvqjNCGdxqigTnew9nLGoII42PNVP3bHrYeMxswiCRM0yubWmN5qk+zsg0zMA==',
        },
        rust: {
          package: 'tree-sitter-rust', version: '0.24.0', license: 'MIT',
          source_commit: '18b0515fca567f5a10aee9978c6d2640e878671a',
          npm_integrity: 'sha512-NWemUDf629Tfc90Y0Z55zuwPCAHkLxWnMf2RznYu4iBkkrQl2o/CHGB7Cr52TyN5F1DAx8FmUnDtCy9iUkXZEQ==',
        },
      },
    },
    corpus: {
      id: 'multilanguage-ast-50x50.v1',
      sha256: digestMultilanguageAstCorpus(pairs),
      synthetic: true,
      family_count_per_language: 10,
      mutation_count_per_family: 5,
      case_count: pairs.length,
    },
    environment: { platform: process.platform, architecture: process.arch, node: process.version },
    footprint: {
      selected_runtime_bytes: await sumFileSizes(selectedPaths),
      rss_delta_bytes: Math.max(0, process.memoryUsage.rss() - rssBefore),
    },
    startup_ms: { runtime_initialization: round(initializationMs), grammar_load: round(grammarLoadMs) },
    parse_ms: summarize(parseDurations),
    metrics: { aggregate: metrics(scores), by_language: byLanguage },
    failures: scores
      .filter((score) =>
        score.class === 'clone-mutation' ? !score.ast_detected : score.ast_detected,
      )
      .map(({ case_id, language, class: caseClass, family, mutation, node_type_dice, subtree_dice }) => ({
        case_id, language, class: caseClass, family, mutation, node_type_dice, subtree_dice,
      })),
  }, null, 2)}\n`);
}

function metrics(scores: readonly { readonly class: string; readonly ast_detected: boolean; readonly token_detected: boolean }[]) {
  const clones = scores.filter((score) => score.class === 'clone-mutation');
  const controls = scores.filter((score) => score.class === 'independent-control');
  return {
    ast_clone_block_rate: fraction(clones.filter((score) => score.ast_detected).length, clones.length),
    ast_control_false_block_rate: fraction(controls.filter((score) => score.ast_detected).length, controls.length),
    token_clone_block_rate: fraction(clones.filter((score) => score.token_detected).length, clones.length),
    token_control_false_block_rate: fraction(controls.filter((score) => score.token_detected).length, controls.length),
  };
}

function fraction(numerator: number, denominator: number) {
  return { numerator, denominator, value: denominator === 0 ? 0 : numerator / denominator };
}

function treeSitterPaths(moduleRoot: string) {
  return {
    module: resolve(moduleRoot, 'web-tree-sitter/web-tree-sitter.js'),
    runtimeWasm: resolve(moduleRoot, 'web-tree-sitter/web-tree-sitter.wasm'),
    grammars: {
      python: resolve(moduleRoot, 'tree-sitter-python/tree-sitter-python.wasm'),
      go: resolve(moduleRoot, 'tree-sitter-go/tree-sitter-go.wasm'),
      java: resolve(moduleRoot, 'tree-sitter-java/tree-sitter-java.wasm'),
      rust: resolve(moduleRoot, 'tree-sitter-rust/tree-sitter-rust.wasm'),
    },
  } as const;
}

function validateTreeSitterModule(value: unknown): TreeSitterModule {
  if (typeof value !== 'object' || value === null || !('Parser' in value) || !('Language' in value)) {
    throw new Error('Unsupported Tree-sitter module shape.');
  }
  return value as TreeSitterModule;
}

function requiredTree(tree: SyntaxTree | null): SyntaxTree {
  if (tree === null) throw new Error('Tree-sitter returned no syntax tree.');
  return tree;
}

async function sumFileSizes(paths: readonly string[]): Promise<number> {
  const sizes = await Promise.all(paths.map(async (path) => (await stat(path)).size));
  return sizes.reduce((total, size) => total + size, 0);
}

function summarize(values: readonly number[]) {
  const sorted = [...values].sort((left, right) => left - right);
  return { samples: sorted.length, p50: quantile(sorted, 0.5), p95: quantile(sorted, 0.95), max: round(sorted.at(-1) ?? 0) };
}

function quantile(sorted: readonly number[], percentile: number): number {
  return round(sorted[Math.max(0, Math.ceil(sorted.length * percentile) - 1)] ?? 0);
}

function round(value: number): number {
  return Math.round(value * 1_000) / 1_000;
}

main().catch(() => {
  process.stderr.write('Multilanguage AST evaluation failed without exposing corpus content.\n');
  process.exitCode = 1;
});
