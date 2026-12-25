import { createHash } from "node:crypto";

/**
 * A reproducible random sample: the items whose hash with the seed is smallest.
 * Unlike a shuffle, it barely moves when a repository appears or is deleted
 * between two runs.
 */
export function draw<T extends { id: number }>(items: T[], size: number, seed: number): T[] {
  const rank = ({ id }: T) => createHash("sha256").update(`${seed}:${id}`).digest("hex");
  return items
    .map((item) => ({ item, key: rank(item) }))
    .sort((a, b) => a.key.localeCompare(b.key))
    .slice(0, size)
    .map(({ item }) => item);
}

/** The 95% Wilson score interval of a proportion, as two fractions. */
export function wilson(hits: number, total: number): [number, number] {
  if (total === 0) return [0, 1];
  const z = 1.96;
  const p = hits / total;
  const scale = 1 + (z * z) / total;
  const middle = (p + (z * z) / (2 * total)) / scale;
  const half = (z * Math.sqrt((p * (1 - p)) / total + (z * z) / (4 * total * total))) / scale;
  return [Math.max(0, middle - half), Math.min(1, middle + half)];
}
