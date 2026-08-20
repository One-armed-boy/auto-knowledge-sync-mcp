import { describe, expect, it } from 'vitest';

import { AST_EVALUATION_LANGUAGES, buildMultilanguageAstCorpus, digestMultilanguageAstCorpus } from '../src/evaluation/multilanguage-ast-corpus.js';

describe('multilanguage AST corpus', () => {
  it('provides 50 clone and 50 independent controls per language', () => {
    const corpus = buildMultilanguageAstCorpus();
    expect(corpus).toHaveLength(400);
    expect(new Set(corpus.map((testCase) => testCase.id)).size).toBe(corpus.length);
    for (const language of AST_EVALUATION_LANGUAGES) {
      const lane = corpus.filter((testCase) => testCase.language === language);
      expect(lane.filter((testCase) => testCase.class === 'clone-mutation')).toHaveLength(50);
      expect(lane.filter((testCase) => testCase.class === 'independent-control')).toHaveLength(50);
      expect(new Set(lane.map((testCase) => testCase.family)).size).toBe(10);
      expect(new Set(lane.map((testCase) => testCase.mutation)).size).toBe(5);
    }
    expect(digestMultilanguageAstCorpus(corpus)).toMatch(/^[0-9a-f]{64}$/u);
  });
});
