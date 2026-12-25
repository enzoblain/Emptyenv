// Counts how many public Stellar repositories ask for a Stellar secret key in an
// environment variable. Method and limits: docs/problem.md.
//
//   GITHUB_TOKEN="$(gh auth token)" node scripts/count/main.ts
//
// It only reads GitHub, keeps everything in memory and prints totals. With
// --review N it also prints links to N random matches, to check them by hand.

import { parseArgs } from "node:util";
import { github } from "./github.ts";
import { ASSIGNMENT, ENV_TEMPLATE_FILE, NOT_A_KEY, README_FILE, README_FORMS, ROLE_NAMED, STELLAR_NAMED, filesToRead, inspect } from "./rule.ts";
import type { RepositoryResult } from "./rule.ts";
import { draw, wilson } from "./sample.ts";

const QUERIES = ["stellar in:name,description,topics", "soroban in:name,description,topics"];
const MAX_FILES = 12;
const MAX_BYTES = 300_000;

const { values } = parseArgs({
  options: {
    from: { type: "string", default: "2025-12-01" },
    to: { type: "string", default: "2026-11-30" },
    sample: { type: "string", default: "1500" },
    seed: { type: "string", default: "1" },
    review: { type: "string", default: "0" },
  },
});
const token = process.env.GITHUB_TOKEN;
if (!token) throw new Error('Set GITHUB_TOKEN, for example GITHUB_TOKEN="$(gh auth token)"');

const log = (line: string) => process.stderr.write(`${line}\n`);
const get = github(token, log);

interface Repository {
  id: number;
  full_name: string;
  default_branch: string;
}

const instant = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");

/** Every result of a query. Search stops at 1000, so busy periods are cut in two. */
async function search(query: string, from: number, to: number, found: Map<number, Repository>): Promise<void> {
  const q = encodeURIComponent(`${query} created:${instant(from)}..${instant(to)}`);
  for (let page = 1; page <= 10; page++) {
    const response = await get(`/search/repositories?q=${q}&per_page=100&page=${page}`);
    if (!response) throw new Error("GitHub refused a search");
    const body = (await response.json()) as { total_count: number; incomplete_results: boolean; items: Repository[] };
    if (body.total_count > 1000 && to - from >= 2000) {
      const middle = from + Math.floor((to - from) / 2000) * 1000;
      await search(query, from, middle, found);
      await search(query, middle + 1000, to, found);
      return;
    }
    if (body.incomplete_results) incomplete++;
    for (const { id, full_name, default_branch } of body.items) found.set(id, { id, full_name, default_branch });
    if (page * 100 >= body.total_count) return;
  }
}

let incomplete = 0;
let truncated = 0;
let unreadable = 0;

async function measure({ full_name, default_branch }: Repository): Promise<RepositoryResult> {
  const tree = await get(`/repos/${full_name}/git/trees/${encodeURIComponent(default_branch)}?recursive=1`);
  if (!tree) {
    unreadable++;
    return inspect([], []);
  }
  const body = (await tree.json()) as { truncated: boolean; tree: { path: string; type: string; sha: string; size?: number }[] };
  if (body.truncated) truncated++;
  const blobs = new Map(body.tree.filter((e) => e.type === "blob").map((e) => [e.path, e]));
  const files: { path: string; text: string }[] = [];
  for (const path of filesToRead([...blobs.keys()], MAX_FILES)) {
    const { sha, size } = blobs.get(path)!;
    if ((size ?? 0) > MAX_BYTES) continue;
    const blob = await get(`/repos/${full_name}/git/blobs/${sha}`, "application/vnd.github.raw+json");
    if (blob) files.push({ path, text: await blob.text() });
  }
  return inspect([...blobs.keys()], files);
}

const start = new Date();
const from = Date.parse(`${values.from}T00:00:00Z`);
const to = Date.parse(`${values.to}T23:59:59Z`);
const found = new Map<number, Repository>();
for (const query of QUERIES) {
  log(`searching: ${query}`);
  await search(query, from, to, found);
  log(`${found.size} repositories so far`);
}

// Sorted so that the draw does not depend on the order of the search results.
const population = [...found.values()].sort((a, b) => a.id - b.id);
const sample = draw(population, Number(values.sample), Number(values.seed));
const results: { repository: Repository; result: RepositoryResult }[] = [];
let next = 0;
await Promise.all(
  Array.from({ length: 4 }, async () => {
    while (next < sample.length) {
      const repository = sample[next++]!;
      results.push({ repository, result: await measure(repository) });
      if (results.length % 100 === 0) log(`${results.length}/${sample.length} read`);
    }
  }),
);
results.sort((a, b) => a.repository.id - b.repository.id);

const matches = results.filter((r) => r.result.names.length > 0);
const percent = (hits: number, total: number) => {
  const [low, high] = wilson(hits, total);
  const show = (x: number) => `${(100 * x).toFixed(1)}%`;
  return `${hits} of ${total} (${show(total ? hits / total : 0)}, 95% interval ${show(low)} to ${show(high)})`;
};
const names = new Map<string, number>();
for (const { result } of matches) for (const name of result.names) names.set(name, (names.get(name) ?? 0) + 1);

console.log(`Run: ${instant(start.getTime())}
Queries (repository search, forks excluded by GitHub):
${QUERIES.map((q) => `  ${q} created:${values.from}..${values.to}`).join("\n")}
Population: ${population.length} repositories (${incomplete} incomplete search pages)
Sample: ${sample.length} drawn at random, seed ${values.seed} (${unreadable} empty or gone, ${truncated} file lists truncated)
Files read: README ${README_FILE} and templates ${ENV_TEMPLATE_FILE}, at most ${MAX_FILES} per repository
Rule: a variable name matching
  ${STELLAR_NAMED}
  or ${ROLE_NAMED}
  and not ${NOT_A_KEY}
  written as ${ASSIGNMENT}
  or, in a README, ${README_FORMS.join(" or ")}

Ask for a Stellar secret key: ${percent(matches.length, sample.length)}
  in an environment template: ${matches.filter((r) => r.result.inEnvTemplate).length}
  in a README only: ${matches.filter((r) => !r.result.inEnvTemplate).length}
  with a sign of Vercel: ${percent(matches.filter((r) => r.result.vercel).length, matches.length)}
Sign of Vercel in the whole sample: ${percent(results.filter((r) => r.result.vercel).length, sample.length)}
Variable names found in at least 5 repositories:
${[...names].filter(([, n]) => n >= 5).sort((a, b) => b[1] - a[1]).map(([name, n]) => `  ${n} ${name}`).join("\n")}`);

if (Number(values.review) > 0) {
  console.log("\nTo check by hand (not saved anywhere):");
  const matched = matches.map((m) => m.repository);
  for (const { full_name } of draw(matched, Number(values.review), Number(values.seed))) {
    console.log(`  https://github.com/${full_name}`);
  }
}
