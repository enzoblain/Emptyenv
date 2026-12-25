// Reads one repository and keeps count of everything that could not be read.

import type { Get } from "./github.ts";
import { filesToRead, inspect } from "./rule.ts";
import type { RepositoryResult } from "./rule.ts";

export const MAX_FILES = 12;
export const MAX_BYTES = 300_000;

export interface Measure {
  result: RepositoryResult;
  /** Gone, empty or blocked: nothing was read. */
  unavailable: boolean;
  /** GitHub cut the file list short. */
  truncated: boolean;
  /** Files GitHub did not give. */
  refused: number;
  /** Files larger than `MAX_BYTES`. */
  oversized: number;
  /** Files past the `MAX_FILES` of a repository. */
  overLimit: number;
}

/** Applies the rule to a repository of GitHub. */
export async function measure(get: Get, repository: { full_name: string; default_branch: string }): Promise<Measure> {
  const { full_name, default_branch } = repository;
  const measured = { unavailable: false, truncated: false, refused: 0, oversized: 0, overLimit: 0 };
  const tree = await get(`/repos/${full_name}/git/trees/${encodeURIComponent(default_branch)}?recursive=1`);
  if (!tree) return { ...measured, unavailable: true, result: inspect([], []) };
  const body = (await tree.json()) as { truncated: boolean; tree: { path: string; type: string; sha: string; size?: number }[] };
  measured.truncated = body.truncated;
  const blobs = new Map(body.tree.filter((e) => e.type === "blob").map((e) => [e.path, e]));
  const wanted = filesToRead([...blobs.keys()], Infinity);
  measured.overLimit = Math.max(wanted.length - MAX_FILES, 0);
  const files: { path: string; text: string }[] = [];
  for (const path of wanted.slice(0, MAX_FILES)) {
    const { sha, size } = blobs.get(path)!;
    if ((size ?? 0) > MAX_BYTES) {
      measured.oversized++;
      continue;
    }
    const blob = await get(`/repos/${full_name}/git/blobs/${sha}`, "application/vnd.github.raw+json");
    if (blob) files.push({ path, text: await blob.text() });
    else measured.refused++;
  }
  return { ...measured, result: inspect([...blobs.keys()], files) };
}
