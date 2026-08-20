export interface StructuralNode {
  readonly type: string;
  readonly namedChildren: readonly StructuralNode[];
}

export interface AstSimilarity {
  readonly node_type_dice: number;
  readonly subtree_dice: number;
}

export function compareAstStructures(left: StructuralNode, right: StructuralNode): AstSimilarity {
  const leftTypes: string[] = [];
  const rightTypes: string[] = [];
  const leftSubtrees: string[] = [];
  const rightSubtrees: string[] = [];
  collectFingerprints(left, leftTypes, leftSubtrees);
  collectFingerprints(right, rightTypes, rightSubtrees);
  return {
    node_type_dice: roundScore(multisetDice(leftTypes, rightTypes)),
    subtree_dice: roundScore(multisetDice(leftSubtrees, rightSubtrees)),
  };
}

export function astSpikeDetectsClone(similarity: AstSimilarity): boolean {
  return similarity.subtree_dice >= 0.72 || similarity.node_type_dice >= 0.94;
}

function collectFingerprints(
  node: StructuralNode,
  types: string[],
  subtrees: string[],
): string {
  types.push(node.type);
  const childFingerprints = node.namedChildren.map((child) =>
    collectFingerprints(child, types, subtrees),
  );
  const fingerprint = `${node.type}(${childFingerprints.join(',')})`;
  subtrees.push(fingerprint);
  return fingerprint;
}

function multisetDice(left: readonly string[], right: readonly string[]): number {
  if (left.length === 0 || right.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const value of left) counts.set(value, (counts.get(value) ?? 0) + 1);
  let intersection = 0;
  for (const value of right) {
    const remaining = counts.get(value) ?? 0;
    if (remaining > 0) {
      intersection += 1;
      counts.set(value, remaining - 1);
    }
  }
  return (2 * intersection) / (left.length + right.length);
}

function roundScore(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}
