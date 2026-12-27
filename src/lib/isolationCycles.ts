import type { IsolationRule } from './types';

export function findCycleIds(
  rules: ReadonlyArray<IsolationRule>,
  validPlayerIds?: ReadonlySet<string>
): Set<string> {
  const parent = new Map<string, string>();
  for (const rule of rules) {
    if (validPlayerIds && (!validPlayerIds.has(rule.playerId) || !validPlayerIds.has(rule.counterpartId))) continue;
    parent.set(rule.playerId, rule.counterpartId);
  }
  const cycles = new Set<string>();
  for (const start of parent.keys()) {
    if (cycles.has(start)) continue;
    const chain: string[] = [];
    const visited = new Set<string>();
    let current: string | undefined = start;
    while (current !== undefined) {
      if (visited.has(current)) {
        const cycleStart = chain.indexOf(current);
        for (const id of chain.slice(cycleStart)) cycles.add(id);
        break;
      }
      visited.add(current);
      chain.push(current);
      current = parent.get(current);
    }
  }
  return cycles;
}
