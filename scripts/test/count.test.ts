import assert from "node:assert/strict";
import { test } from "node:test";
import { github } from "../count/github.ts";
import type { Get } from "../count/github.ts";
import { MAX_BYTES, MAX_FILES, measure } from "../count/measure.ts";
import { filesToRead, inspect, isStellarSecretName } from "../count/rule.ts";
import { draw, wilson } from "../count/sample.ts";

test("names that ask for a Stellar secret key", () => {
  for (const name of ["STELLAR_SECRET_KEY", "SOROBAN_PRIVATE_KEY", "SECRET_KEY_STELLAR", "ADMIN_SECRET", "SOURCE_SECRET_KEY", "NEXT_PUBLIC_ISSUER_SECRET"]) {
    assert.ok(isStellarSecretName(name), name);
  }
});

test("names that do not", () => {
  for (const name of ["SECRET_KEY", "PRIVATE_KEY", "DEPLOYER_PRIVATE_KEY", "STELLAR_PUBLIC_KEY", "STELLAR_WEBHOOK_SECRET", "ADMIN_JWT_SECRET", "SERVER_SESSION_SECRET", "STRIPE_SIGNING_SECRET", "STELLAR_SECRET_NAME", "BADMIN_SECRET"]) {
    assert.ok(!isStellarSecretName(name), name);
  }
});

test("a template line counts, a commented one does not", () => {
  const read = (text: string) => inspect([".env.example"], [{ path: ".env.example", text }]);
  assert.deepEqual(read("export STELLAR_SECRET_KEY=\n").names, ["STELLAR_SECRET_KEY"]);
  assert.deepEqual(read("# STELLAR_SECRET_KEY=\n").names, []);
  assert.deepEqual(read("Set STELLAR_SECRET_KEY before running\n").names, []);
});

test("a README counts in code, tables and lists, not in prose", () => {
  const read = (text: string) => inspect(["README.md"], [{ path: "README.md", text }]).names;
  assert.deepEqual(read("const k = process.env.ADMIN_SECRET;"), ["ADMIN_SECRET"]);
  assert.deepEqual(read('process.env["PAYER_SECRET"]'), ["PAYER_SECRET"]);
  assert.deepEqual(read("| `STELLAR_SECRET` | the key |"), ["STELLAR_SECRET"]);
  assert.deepEqual(read("- `TREASURY_SECRET_KEY`: the key"), ["TREASURY_SECRET_KEY"]);
  assert.deepEqual(read("Never commit your STELLAR_SECRET_KEY."), []);
});

test("signs of Vercel", () => {
  assert.ok(inspect(["web/vercel.json"], []).vercel);
  assert.ok(inspect([], [{ path: "README.md", text: "Deployed on Vercel." }]).vercel);
  assert.ok(!inspect(["node_modules/x/vercel.json"], []).vercel);
});

test("only READMEs and templates are read, never a real .env", () => {
  const paths = [".env", "app/.env.local", "app/.env.local.example", "README.md", "env.example", "node_modules/a/README.md", "src/index.ts"];
  assert.deepEqual(filesToRead(paths, 10), ["env.example", "README.md", "app/.env.local.example"]);
  assert.equal(filesToRead(paths, 1).length, 1);
});

test("the draw repeats with its seed and survives a deleted repository", () => {
  const items = Array.from({ length: 100 }, (_, id) => ({ id }));
  const first = draw(items, 10, 7);
  assert.deepEqual(draw([...items].reverse(), 10, 7), first);
  assert.notDeepEqual(draw(items, 10, 8), first);
  const kept = draw(items.filter((item) => item.id !== first[0]!.id), 10, 7);
  assert.deepEqual(kept.slice(0, 9), first.slice(1));
  assert.equal(new Set(draw(items, 200, 7)).size, 100);
});

test("the interval surrounds the proportion", () => {
  const [low, high] = wilson(10, 100);
  assert.ok(low > 0.05 && low < 0.1 && high > 0.1 && high < 0.18);
});

/** A GitHub that gives each answer in turn and records the waits. */
function answering(...answers: Response[]) {
  const waits: number[] = [];
  const get = github(
    "test-token",
    () => {},
    async () => answers.shift()!,
    async (ms) => void waits.push(ms),
  );
  return { get, waits };
}
const refusal = (status: number, message: string, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ message }), { status, headers });

test("an unknown refusal stops the count", async () => {
  await assert.rejects(answering(refusal(403, "Resource not accessible")).get("/repos/a/b"), /403/);
  await assert.rejects(answering(refusal(401, "Bad credentials")).get("/repos/a/b"), /401/);
});

test("a repository that is gone, empty or blocked is reported as such", async () => {
  for (const answer of [refusal(404, ""), refusal(409, ""), refusal(451, ""), refusal(403, "Repository access blocked")]) {
    assert.equal(await answering(answer).get("/repos/a/b"), null);
  }
});

test("a rate limit with an empty body is waited out", async () => {
  const { get, waits } = answering(
    new Response(null, { status: 403, headers: { "retry-after": "7" } }),
    new Response(null, { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "0" } }),
    new Response("ok"),
  );
  assert.equal(await (await get("/repos/a/b"))!.text(), "ok");
  assert.deepEqual(waits, [7000, 1000]);
  await assert.rejects(answering(new Response(null, { status: 403 })).get("/repos/a/b"), /403/);
});

test("a rate limit is waited out", async () => {
  const { get, waits } = answering(
    refusal(403, "API rate limit exceeded", { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "0" }),
    refusal(403, "You have exceeded a secondary rate limit"),
    refusal(429, "", { "retry-after": "7" }),
    new Response("ok"),
  );
  assert.equal(await (await get("/repos/a/b"))!.text(), "ok");
  assert.deepEqual(waits, [1000, 60_000, 7000]);
});

test("a rate limit that never ends stops the count", async () => {
  for (const headers of [{ "retry-after": "7" }, {}] as Record<string, string>[]) {
    const { get, waits } = answering(...Array.from({ length: 50 }, () => refusal(429, "", headers)));
    await assert.rejects(get("/repos/a/b"), /still refuses after 10 waits/);
    assert.equal(waits.length, 10);
  }
});

test("a server error is tried five times", async () => {
  const { get, waits } = answering(...Array.from({ length: 5 }, () => refusal(502, "")));
  await assert.rejects(get("/repos/a/b"), /502/);
  assert.equal(waits.length, 4);
});

test("every file that is not read is counted", async () => {
  const entries = [
    { path: "README.md", size: 10 },
    { path: ".env.example", size: MAX_BYTES + 1 },
    ...Array.from({ length: MAX_FILES }, (_, i) => ({ path: `p${i}/README.md`, size: 10 })),
  ].map((entry, i) => ({ ...entry, type: "blob", sha: `${i}` }));
  // A GitHub that lists the files and gives none of them.
  const get: Get = async (path) => (path.includes("/trees/") ? Response.json({ truncated: true, tree: entries }) : null);
  const measured = await measure(get, { full_name: "a/b", default_branch: "main" });
  assert.deepEqual(
    [measured.refused, measured.oversized, measured.overLimit, measured.truncated, measured.unavailable],
    [MAX_FILES - 1, 1, 2, true, false],
  );
  assert.ok((await measure(async () => null, { full_name: "a/b", default_branch: "main" })).unavailable);
});
