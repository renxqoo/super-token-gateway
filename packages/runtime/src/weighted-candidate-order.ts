import { capacityHeadroomFactor } from "@gateway/kernel";
import type { RoutableCandidate } from "./router-types.ts";

export function partitionByCapacityLoad<T extends { route: RoutableCandidate }>(
  group: T[],
  channelLoad: ((channelId: string) => number) | undefined,
): T[][] {
  if (!channelLoad || group.length <= 1) return [group];
  const ready: T[] = [];
  const full: T[] = [];
  for (const item of group) (channelLoad(item.route.channel_id) >= 1 ? full : ready).push(item);
  return ready.length > 0 && full.length > 0 ? [ready, full] : [group];
}

export function candidateLoadWeightFactor(
  channelLoad: ((channelId: string) => number) | undefined,
  channelId: string,
): number {
  if (!channelLoad) return 1;
  const factor = capacityHeadroomFactor(channelLoad(channelId));
  return factor > 0 ? factor : 0.05;
}

const REMOVED_WEIGHT = -1;

export function pickWeighted(weights: readonly number[], draw: number): number {
  let total = 0;
  let lastPositive = -1;
  for (let i = 0; i < weights.length; i++) {
    const w = weights[i]!;
    if (w > 0) {
      total += w;
      lastPositive = i;
    }
  }
  if (total <= 0) return 0;
  let pick = draw * total;
  for (let i = 0; i < weights.length; i++) {
    const w = weights[i]!;
    if (w <= 0) continue;
    pick -= w;
    if (pick <= 0) return i;
  }
  return lastPositive >= 0 ? lastPositive : weights.length - 1;
}

export function appendWeightedCandidates<T extends RoutableCandidate>(
  group: readonly { route: T; probe?: symbol | undefined }[],
  weights: readonly number[],
  random: () => number,
  ordered: { route: T; probe?: symbol | undefined }[],
  compareFirst: ((index: number, draw: number) => void) | undefined,
  firstOnly: boolean,
): void {
  const firstDraw = random();
  const firstIndex = pickWeighted(weights, firstDraw);
  compareFirst?.(firstIndex, firstDraw);
  const first = group[firstIndex]!;
  ordered.push({ route: first.route, probe: first.probe });
  if (firstOnly) return;
  if (group.length === 2) {
    const last = group[1 - firstIndex]!;
    random();
    ordered.push({ route: last.route, probe: last.probe });
    return;
  }

  const leafBase = 2 ** Math.ceil(Math.log2(group.length));
  const sums = new Float64Array(leafBase * 2);
  sums.set(weights, leafBase);
  sums[leafBase + firstIndex] = REMOVED_WEIGHT;
  for (let node = leafBase - 1; node > 0; node--) {
    sums[node] = Math.max(sums[node * 2]!, 0) + Math.max(sums[node * 2 + 1]!, 0);
  }

  let firstRemaining = leafBase;
  for (let position = 1; position < group.length; position++) {
    const draw = random();
    const totalRemaining = sums[1]!;
    let target = draw * totalRemaining;
    let node = 1;
    if (totalRemaining <= 0) {
      while (sums[firstRemaining] === REMOVED_WEIGHT) firstRemaining++;
      node = firstRemaining;
    } else if (target === 0) {
      while (node < leafBase) {
        const left = node * 2;
        node = sums[left]! > 0 ? left : left + 1;
      }
    } else {
      while (node < leafBase) {
        const left = node * 2;
        const leftWeight = sums[left]!;
        if (sums[left + 1]! <= 0 || (leftWeight > 0 && target <= leftWeight)) {
          node = left;
        } else {
          target -= Math.max(leftWeight, 0);
          node = left + 1;
        }
      }
    }
    const index = node - leafBase;
    const chosen = group[index]!;
    ordered.push({ route: chosen.route, probe: chosen.probe });
    sums[node] = REMOVED_WEIGHT;
    for (node >>= 1; node > 0; node >>= 1) {
      sums[node] = Math.max(sums[node * 2]!, 0) + Math.max(sums[node * 2 + 1]!, 0);
    }
  }
}
