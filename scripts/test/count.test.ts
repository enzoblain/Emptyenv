import assert from "node:assert/strict";
import { test } from "node:test";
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
