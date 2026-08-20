import { describe, expect, it } from 'vitest';

import { astSpikeDetectsClone, compareAstStructures, type StructuralNode } from '../src/evaluation/ast-clone-spike.js';

function node(type: string, ...namedChildren: StructuralNode[]): StructuralNode {
  return { type, namedChildren };
}

describe('AST clone spike', () => {
  it('is insensitive to identifier text and can use subtree structure', () => {
    const source = node(
      'function_declaration',
      node('identifier'),
      node('formal_parameters', node('required_parameter', node('identifier'))),
      node('statement_block', node('return_statement', node('call_expression', node('identifier')))),
    );
    const renamed = node(
      'function_declaration',
      node('identifier'),
      node('formal_parameters', node('required_parameter', node('identifier'))),
      node('statement_block', node('return_statement', node('call_expression', node('identifier')))),
    );
    const independent = node(
      'class_declaration',
      node('identifier'),
      node('class_body', node('method_definition', node('statement_block'))),
    );

    const cloneScore = compareAstStructures(source, renamed);
    const independentScore = compareAstStructures(source, independent);
    expect(cloneScore).toEqual({ node_type_dice: 1, subtree_dice: 1 });
    expect(astSpikeDetectsClone(cloneScore)).toBe(true);
    expect(astSpikeDetectsClone(independentScore)).toBe(false);
  });
});
