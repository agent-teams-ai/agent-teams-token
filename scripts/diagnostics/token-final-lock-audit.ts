import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const EXPECTED = {
  "sourceRevision": "a8fd505a912ad52e7ab164bc45f32d5b7f3fbac6",
  "sourceTree": "93f9a8d688e33e5219579797a29cd4436f323f21",
  "lockGitBlob": "47973ecb8cbc82e5876320185bd473864d1f9967",
  "lockSha256": "e5820b7579f286b1422a34e2afea506aaaa8a8875beef553ead2990bb9a3fc36",
  "lockBytes": 89534,
  "packageCoordinates": 275,
  "securityGitBlob": "b7ef042f462465b1cb7ddd4d8ba53bbd620aa7a2",
  "securitySha256": "875cbf6018b3312074f048f462fa027bc3cdb4fbece4ae49018d8ed0fa7ed8c9",
  "publicManagedCycle": {
    "driver": "c7d4b7dda03b6576d4f9d3ff456dfff83020bbdd",
    "run": 46235564040,
    "attempt": 1,
    "job": 141260695711,
    "portableManifestSha256": "f0ef02c3f8ca6bbe37e975ff91377e048eef736446627404566f7ed196526214"
  }
} as const;
const ENDPOINT = "https://registry.npmjs.org/-/npm/v1/security/advisories/bulk";
const LIMIT = 2 * 1024 * 1024;
type Row = Record<string, unknown>;
type Coordinate = { key: string; name: string; version: string; resolution: string };
function row(value: unknown): Row {
  assert.ok(value !== null && typeof value === "object" && !Array.isArray(value));
  return value as Row;
}
function string(value: unknown): string {
  assert.equal(typeof value, "string"); return value as string;
}
function array(value: unknown): unknown[] {
  assert.ok(Array.isArray(value)); return value as unknown[];
}
function digest(bytes: Buffer): string { return createHash("sha256").update(bytes).digest("hex"); }
function git(root: string, args: string[]): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: LIMIT }).trim();
}
function environment(name: string): string {
  const value = process.env[name]; assert.ok(value !== undefined && value.length > 0); return value;
}
async function emit(root: string, name: string, bytes: Buffer): Promise<void> {
  assert.ok(bytes.length <= 3 * LIMIT);
  await writeFile(join(root, name), bytes, { flag: "wx", mode: 0o600 });
  const encoded = bytes.toString("base64"), chunkSize = 6000;
  const chunks = Math.ceil(encoded.length / chunkSize);
  process.stdout.write("ADVISORY_EVIDENCE_BEGIN " + JSON.stringify({
    name, bytes: bytes.length, sha256: digest(bytes), chunks,
  }) + "\n");
  for (let index = 0; index < chunks; index++) {
    process.stdout.write("ADVISORY_EVIDENCE_CHUNK " + JSON.stringify({
      name, index, data: encoded.slice(index * chunkSize, (index + 1) * chunkSize),
    }) + "\n");
  }
  process.stdout.write("ADVISORY_EVIDENCE_END " + JSON.stringify({ name, chunks }) + "\n");
}
function coordinates(value: unknown): Coordinate[] {
  return array(value).map((entry) => {
    const item = row(entry);
    const result = {
      key: string(item["key"]), name: string(item["name"]),
      version: string(item["version"]), resolution: string(item["resolution"]),
    };
    assert.match(result.name, /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/u);
    assert.match(result.version, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u);
    assert.equal(result.key, result.name + "@" + result.version);
    assert.match(result.resolution, /^resolution: \{integrity: sha512-[A-Za-z0-9+/]{86}==\}$/u);
    return result;
  });
}
async function lockedInventory(source: string, tooling: string, bytes: Buffer): Promise<Coordinate[]> {
  const security: unknown = await import(pathToFileURL(join(source, "scripts/security/check.mjs")).href);
  const check = row(security)["checkLockIntegrity"]; assert.equal(typeof check, "function");
  const result = coordinates((check as (text: string) => unknown)(bytes.toString("utf8")));
  assert.equal(result.length, EXPECTED.packageCoordinates);
  assert.equal(new Set(result.map((entry) => entry.key)).size, result.length);
  const require = createRequire(join(tooling, "package.json"));
  const manifest = row(JSON.parse(await readFile(require.resolve("yaml/package.json"), "utf8")) as unknown);
  assert.equal(manifest["name"], "yaml"); assert.equal(manifest["version"], "2.9.0");
  const parse = row(require("yaml") as unknown)["parse"]; assert.equal(typeof parse, "function");
  const lock = row((parse as (text: string, options: Row) => unknown)(
    bytes.toString("utf8"), { uniqueKeys: true, maxAliasCount: 0 },
  ));
  const completeKeys = Object.keys(row(lock["packages"])).sort();
  assert.deepEqual(result.map((entry) => entry.key).sort(), completeKeys);
  return result;
}
async function boundedResponse(response: Response): Promise<Buffer> {
  assert.ok(response.body !== null);
  const reader = response.body.getReader(), chunks: Buffer[] = [];
  let size = 0;
  try {
    for (;;) {
      const item = await reader.read();
      if (item.done) { break; }
      size += item.value.byteLength;
      assert.ok(size <= LIMIT, "Registry response exceeds the retained evidence bound");
      chunks.push(Buffer.from(item.value));
    }
  } catch (error) {
    await reader.cancel(); throw error;
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}
function validateAdvisories(value: unknown, inventory: Record<string, string[]>): Row {
  const response = row(value);
  for (const [name, rawItems] of Object.entries(response)) {
    assert.ok(Object.hasOwn(inventory, name), "Unexpected advisory package: " + name);
    const items = array(rawItems); assert.ok(items.length > 0);
    for (const raw of items) {
      const item = row(raw);
      assert.ok(typeof item["id"] === "string" || Number.isSafeInteger(item["id"]));
      for (const key of ["url", "title", "severity", "vulnerable_versions"]) {
        assert.ok(string(item[key]).length > 0, "Missing advisory field " + key);
      }
      const url = new URL(string(item["url"])); assert.equal(url.protocol, "https:");
      assert.ok(["info", "low", "moderate", "high", "critical"].includes(string(item["severity"])));
    }
  }
  return response;
}
async function main(): Promise<void> {
  assert.equal(process.version, "v26.12.1");
  assert.equal(environment("GITHUB_REPOSITORY"), "agent-teams-ai/agent-teams-token");
  assert.equal(environment("GITHUB_REPOSITORY_ID"), "1348461381");
  assert.equal(environment("GITHUB_EVENT_NAME"), "push");
  assert.equal(environment("GITHUB_REF"), "refs/heads/diagnostic/token-remediated-native-lock-audit-20261129");
  const workspace = resolve(environment("GITHUB_WORKSPACE"));
  const source = join(workspace, "audited"), tooling = join(environment("AUDIT_ROOT"), "typecheck");
  const evidence = join(environment("AUDIT_ROOT"), "evidence");
  const driver = join(workspace, "driver");
  assert.equal(git(driver, ["rev-parse", "HEAD"]), environment("GITHUB_SHA"));
  assert.equal(git(source, ["rev-parse", "HEAD"]), EXPECTED.sourceRevision);
  assert.equal(git(source, ["rev-parse", "HEAD^{tree}"]), EXPECTED.sourceTree);
  assert.equal(git(source, ["status", "--porcelain", "--untracked-files=all"]), "");
  const lock = await readFile(join(source, "pnpm-lock.yaml"));
  assert.equal(lock.length, EXPECTED.lockBytes); assert.equal(digest(lock), EXPECTED.lockSha256);
  assert.equal(git(source, ["hash-object", "pnpm-lock.yaml"]), EXPECTED.lockGitBlob);
  assert.equal(git(source, ["ls-tree", "HEAD", "--", "pnpm-lock.yaml"]),
    "100644 blob " + EXPECTED.lockGitBlob + "\tpnpm-lock.yaml");
  const security = await readFile(join(source, "scripts/security/check.mjs"));
  assert.equal(digest(security), EXPECTED.securitySha256);
  assert.equal(git(source, ["hash-object", "scripts/security/check.mjs"]), EXPECTED.securityGitBlob);
  const packages = await lockedInventory(source, tooling, lock);
  const names = new Map<string, Set<string>>();
  for (const entry of packages) {
    const versions = names.get(entry.name) ?? new Set<string>(); versions.add(entry.version); names.set(entry.name, versions);
  }
  const inventory = Object.fromEntries([...names].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([name, versions]) => [name, [...versions].sort()]));
  assert.equal(Object.values(inventory).flat().length, EXPECTED.packageCoordinates);
  const request = Buffer.from(JSON.stringify(inventory));
  await emit(evidence, "npm-bulk-request.json", request);
  const startedAt = new Date().toISOString();
  const response = await fetch(ENDPOINT, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(60_000),
    headers: { "content-type": "application/json", accept: "application/json" }, body: request.toString("utf8"),
  });
  const rawResponse = await boundedResponse(response);
  await emit(evidence, "npm-bulk-response.json", rawResponse);
  const transport = {
    endpoint: ENDPOINT, startedAt, observedAt: new Date().toISOString(), status: response.status,
    url: response.url, headersScope: "response metadata excluding set-cookie",
    headers: Object.fromEntries([...response.headers].filter(([name]) => name.toLowerCase() !== "set-cookie")),
    requestSha256: digest(request), responseSha256: digest(rawResponse),
  };
  await emit(evidence, "npm-bulk-transport.json", Buffer.from(JSON.stringify(transport, null, 2) + "\n"));
  assert.equal(response.status, 200, "Registry advisory response was not HTTP 200");
  assert.equal(response.url, ENDPOINT);
  const contentType = response.headers.get("content-type");
  if (contentType !== null) { assert.match(contentType, /^application\/json(?:\s*;|$)/iu); }
  const advisories = validateAdvisories(JSON.parse(rawResponse.toString("utf8")) as unknown, inventory);
  assert.equal(git(source, ["rev-parse", "HEAD"]), EXPECTED.sourceRevision);
  assert.equal(git(source, ["status", "--porcelain", "--untracked-files=all"]), "");
  assert.ok(lock.equals(await readFile(join(source, "pnpm-lock.yaml"))));
  const advisoryCount = Object.values(advisories).reduce<number>((count, items) => count + array(items).length, 0);
  const report = {
    schemaVersion: 1, scope: "complete physical lock inventory including development and platform packages",
    ...EXPECTED, driverRevision: environment("GITHUB_SHA"), node: process.version, executable: process.execPath,
    workflowRun: environment("GITHUB_RUN_ID"), workflowAttempt: environment("GITHUB_RUN_ATTEMPT"),
    transport, packages, inventory, advisories, advisoryCount,
    finalSecurityGatePassed: false, nativeE2EQualified: false,
  };
  await emit(evidence, "final-lock-advisory-report.json", Buffer.from(JSON.stringify(report, null, 2) + "\n"));
  process.stdout.write("BULK_ADVISORY_COMPLETE packageCoordinates=" + packages.length + " advisories=" + advisoryCount + "\n");
  assert.equal(advisoryCount, 0, "The exact final lock contains current registry advisories");
}
try { await main(); } catch (error: unknown) {
  const failure = { name: error instanceof Error ? error.name : "Unknown", message: error instanceof Error ? error.message : String(error) };
  const evidence = join(environment("AUDIT_ROOT"), "evidence");
  await emit(evidence, "advisory-acquisition-failure.json", Buffer.from(JSON.stringify(failure, null, 2) + "\n"));
  process.exitCode = 1;
}
