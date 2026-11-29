import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { parseDocument } from "yaml";

type Mapping = Record<string, unknown>;

const SOURCE_LOCK_SHA256 =
  "1dc20d6842695f5e66654587812a2e97a961032d781fe1831c4fc16c80a00e76";
const PARENT_WORKSPACE_SHA256 =
  "d7799f7cf7ff9a34af889a084e7a9c9aaefcf5f60eca59cd484d05ca5f6eb9ac";
const INPUT_WORKSPACE_SHA256 =
  "1351c64f8abd923d247551d21cb6be881fccfe128889b504e311f014bc3a00f7";
const OLD_KEY = "minimatch@10.2.6";
const FIXED_KEY = "minimatch@11.0.9";
const ESLINT_KEY = "eslint@10.3.0(supports-color@8.1.1)";
const SELECTOR = "eslint@10.3.0>minimatch";
const FIXED_INTEGRITY =
  "sha512-KCFkfyjqerNlSstjlhIGNXIKZGA/6O4V4RlhZ+Dsr621SPPw0mzlypE9D9ZOoPiVefHID+j7/XuMMlqfD/F60Q==";

function mapping(value: unknown, label: string): Mapping {
  assert(value !== null && typeof value === "object" && !Array.isArray(value), label);
  return value as Mapping;
}

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function readYaml(path: string): Promise<{ bytes: Buffer; value: Mapping }> {
  const bytes = await readFile(path);
  assert(bytes.byteLength > 0 && bytes.byteLength <= 1_048_576, "bounded YAML");
  const text = bytes.toString("utf8");
  assert(Buffer.from(text, "utf8").equals(bytes), "lossless UTF-8");
  const document = parseDocument(text, { uniqueKeys: true });
  assert.equal(document.errors.length, 0, "valid unique-key YAML");
  const value: unknown = document.toJS({ maxAliasCount: 0 });
  return { bytes, value: mapping(value, "YAML root mapping") };
}

function changedKeys(before: Mapping, after: Mapping): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((key) => {
      try {
        assert.deepEqual(after[key], before[key]);
        return false;
      } catch {
        return true;
      }
    })
    .sort();
}

function retainedExcept(
  before: Mapping,
  after: Mapping,
  omitted: string[],
  label: string,
): void {
  const expectedKeys = Object.keys(before).filter((key) => !omitted.includes(key)).sort();
  assert.deepEqual(Object.keys(after).sort(), expectedKeys, label + " complete keys");
  for (const key of expectedKeys) {
    assert.deepEqual(after[key], before[key], label + " " + key);
  }
}

async function main(): Promise<void> {
  assert.equal(process.version, "v26.11.1", "physical source runtime");
  assert.equal(process.argv.length, 7, "five finite input paths");
  const sourcePath = process.argv[2];
  const candidatePath = process.argv[3];
  const parentWorkspacePath = process.argv[4];
  const inputWorkspacePath = process.argv[5];
  const reportPath = process.argv[6];
  assert(sourcePath && candidatePath && parentWorkspacePath && inputWorkspacePath && reportPath);
  const source = await readYaml(sourcePath);
  const candidate = await readYaml(candidatePath);
  const parentWorkspace = await readYaml(parentWorkspacePath);
  const inputWorkspace = await readYaml(inputWorkspacePath);
  assert.equal(digest(source.bytes), SOURCE_LOCK_SHA256, "actual retained source lock");
  assert.equal(digest(parentWorkspace.bytes), PARENT_WORKSPACE_SHA256, "actual parent workspace");
  assert.equal(digest(inputWorkspace.bytes), INPUT_WORKSPACE_SHA256, "reviewed input workspace");

  const oldPackages = mapping(source.value["packages"], "source packages");
  const newPackages = mapping(candidate.value["packages"], "candidate packages");
  const oldSnapshots = mapping(source.value["snapshots"], "source snapshots");
  const newSnapshots = mapping(candidate.value["snapshots"], "candidate snapshots");
  const observed = {
    schemaVersion: 1,
    outcome: "observed",
    sourceLockSha256: digest(source.bytes),
    candidateLockSha256: digest(candidate.bytes),
    parentWorkspaceSha256: digest(parentWorkspace.bytes),
    inputWorkspaceSha256: digest(inputWorkspace.bytes),
    sourceCounts: { packages: Object.keys(oldPackages).length, snapshots: Object.keys(oldSnapshots).length },
    candidateCounts: { packages: Object.keys(newPackages).length, snapshots: Object.keys(newSnapshots).length },
    changedTopLevelKeys: changedKeys(source.value, candidate.value),
    changedPackageKeys: changedKeys(oldPackages, newPackages),
    changedSnapshotKeys: changedKeys(oldSnapshots, newSnapshots),
    selector: SELECTOR,
    replacement: "11.0.9",
    advisory: "GHSA-g3hv-75wg-m249",
    currentRegistryAuditExecuted: false,
    managedLifecycleExecuted: false,
    finalSecurityQualified: false,
    nativeProductRollbackQualified: false,
  };
  await writeFile(reportPath, JSON.stringify(observed, null, 2) + "\n");

  assert.equal(Object.keys(oldPackages).length, 289, "source package census");
  assert.equal(Object.keys(oldSnapshots).length, 289, "source snapshot census");
  assert.equal(source.value["overrides"], undefined, "no prior override");
  assert.deepEqual(candidate.value["overrides"], { [SELECTOR]: "11.0.9" });
  const { overrides: _override, ...candidateOther } = candidate.value;
  const { packages: _packages, snapshots: _snapshots, ...sourceOther } = source.value;
  const { packages: _newPackages, snapshots: _newSnapshots, ...candidateOtherFields } = candidateOther;
  assert.deepEqual(candidateOtherFields, sourceOther, "all remaining lock sections retained");
  assert.deepEqual(mapping(source.value["settings"], "source settings")["autoInstallPeers"], false);
  assert.deepEqual(mapping(oldPackages[FIXED_KEY], "existing fixed metadata")["resolution"], {
    integrity: FIXED_INTEGRITY,
  });
  retainedExcept(oldPackages, newPackages, [OLD_KEY], "package metadata");

  const oldEslint = mapping(oldSnapshots[ESLINT_KEY], "source ESLint snapshot");
  const oldDependencies = mapping(oldEslint["dependencies"], "source ESLint dependencies");
  assert.equal(oldDependencies["minimatch"], "10.2.6");
  assert.deepEqual(newSnapshots[ESLINT_KEY], {
    ...oldEslint,
    dependencies: { ...oldDependencies, minimatch: "11.0.9" },
  }, "only the ESLint minimatch edge changes");
  const oldRemaining = { ...oldSnapshots };
  const newRemaining = { ...newSnapshots };
  delete oldRemaining[ESLINT_KEY];
  delete newRemaining[ESLINT_KEY];
  retainedExcept(oldRemaining, newRemaining, [OLD_KEY], "all remaining snapshots");

  const expectedWorkspace: Mapping = {
    ...parentWorkspace.value,
    overrides: { [SELECTOR]: "11.0.9" },
  };
  assert.deepEqual(inputWorkspace.value, expectedWorkspace, "only the scoped override changes workspace policy");
  assert.deepEqual(inputWorkspace.value["allowBuilds"], { "bun@1.4.3": false });
  assert.equal(inputWorkspace.value["autoInstallPeers"], false);
  assert.equal(inputWorkspace.value["catalogMode"], "strict");
  await writeFile(
    reportPath,
    JSON.stringify({ ...observed, outcome: "exact-bounded-change" }, null, 2) + "\n",
  );
  process.stdout.write(
    "TOKEN_ADVISORY_HOST_GRAPH_COMPLETE packages=288 snapshots=288 selector=" +
      SELECTOR + " security-qualified=false\n",
  );
}

await main();
