import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, readlink, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { buildSelectedTargetLock, type SelectedTargetLock } from "./docs-retained-target-lock.ts";

type Row = Record<string, unknown>;
type Source = { id: string; revision: string; tree: string; pnpm: string };
type HostBaseline = { revision: string; tree: string };
type HostImage = { path: string; before: Buffer; after: Buffer; beforeFact: FileFact; afterFact: FileFact };
type Image = { contentBase64: string; digest: string; mode: number };
type Operation = { path: string; before: Image; after: Image };
type Selection = {
  path: string; digest: string; proof: string; bytes: Buffer;
  value: Row; operations: Operation[];
};
type FileFact = { path: string; kind: string; mode: number; digest: string | null };
type Snapshot = { revision: string; tree: string; status: string; index: string; files: FileFact[] };
type Result = { code: number | null; signal: string | null; error: string | null; stdout: string; stderr: string };
type Run = (label: string, executable: string, args: string[], cwd: string, expected?: number) => Promise<Result>;
type Binding = {
  repository: string; source: Source; cohort: string; authority: string;
  hostBaseline: HostBaseline; hostPaths: readonly string[]; diagnosticRef: string;
  registryBlob: string; registryDigest: string; recordDigest: string;
  eventDigest: string; closureDigest: string; controllerIntegrity: string; kernelIntegrity: string;
};
type Context = {
  binding: Binding; driver: string; consumer: string; root: string; evidence: string;
  node24: string; node26: string; corepack: string; controller: string; run: Run;
  rootIdentity: Row; selectedTargetLock: SelectedTargetLock | null;
};

const sources: Readonly<Record<string, Source | null>> = {
  "agent-teams-ai/agent-runtime": null,
  "agent-teams-ai/agent-teams-token": {
    id: "1348461381", revision: "de8ed965c7f09d8618f5781ef47826d9b99893e3",
    tree: "f197b087ffb3015a60c4a93a7c79a6370ec245ec", pnpm: "11.24.0",
  },
};
const hostBaselines: Readonly<Record<string, HostBaseline>> = {
  "agent-teams-ai/agent-runtime": {
    revision: "be8a55df3f5cf177a08fe7e2c5492c957872cbaf",
    tree: "aa357eee0fbb68a0c32cf796a7cebed6a0728d54",
  },
  "agent-teams-ai/agent-teams-token": {
    revision: "8ca6627167bfbc2ffa6be93be1e58b48be94536f",
    tree: "514fc5c77623b125aac56f55a4fd467bf55558d2",
  },
};
const hostPaths: Readonly<Record<string, readonly string[]>> = {
  "agent-teams-ai/agent-runtime": [
    "architecture/foundation/dependency-declarations.yaml", "package.json",
    "packages/contexts/provider-access/package.json", "packages/contexts/runtime-security/package.json",
    "pnpm-lock.yaml", "pnpm-workspace.yaml",
  ],
  "agent-teams-ai/agent-teams-token": [
    "architecture/foundation/dependency-declarations.yaml", "package.json", "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
  ],
};
const diagnosticRefs: Readonly<Record<string, string>> = {
  "agent-teams-ai/agent-runtime": "refs/heads/diagnostic/docs-retained-lifecycle-runtime-native-host-20261129",
  "agent-teams-ai/agent-teams-token": "refs/heads/diagnostic/docs-retained-lifecycle-token-advisory-host-20261129",
};
const sourceCohort = "docs-2026-10-03-stable31";
const profilePath = "architecture/foundation/docs-consumer-integration.json";
const managedPaths = new Set([
  ".node-version", "AGENTS.md", profilePath, "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml",
  ".agents/skills/docs-authoring/SKILL.md", ".github/workflows/docs-protocol.yml",
  "architecture/foundation/docs-protocol-managed-state.json",
]);
const newFiles = [
  ".github/workflows/docs-retained-lifecycle.yml",
  "scripts/diagnostics/docs-retained-lifecycle.binding.json",
  "scripts/diagnostics/docs-retained-lifecycle.ts",
  "scripts/diagnostics/docs-retained-target-lock.ts",
  "tsconfig.docs-retained-lifecycle.json",
].toSorted();
const sha256 = (bytes: Uint8Array | string): string =>
  "sha256:" + createHash("sha256").update(bytes).digest("hex");
const object = (value: unknown): Row => {
  assert.ok(value !== null && typeof value === "object" && !Array.isArray(value));
  return value as Row;
};
const array = (value: unknown): unknown[] => { assert.ok(Array.isArray(value)); return value; };
const text = (value: unknown): string => { assert.equal(typeof value, "string"); return value as string; };
const json = (bytes: Uint8Array | string): Row =>
  object(JSON.parse(typeof bytes === "string" ? bytes : Buffer.from(bytes).toString("utf8")));
const readJson = async (path: string): Promise<Row> => json(await readFile(path));
const saveJson = async (path: string, value: unknown): Promise<void> =>
  writeFile(path, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 });

function digest(value: unknown): string {
  const result = text(value);
  assert.match(result, /^sha256:(?!0{64}$)[a-f0-9]{64}$/u);
  return result;
}
function sha(value: unknown): string {
  const result = text(value);
  assert.match(result, /^(?!0{40}$)[a-f0-9]{40}$/u);
  return result;
}
function integrity(value: unknown): string {
  const result = text(value);
  assert.match(result, /^sha512-[A-Za-z0-9+/]{86}==$/u);
  return result;
}
function selectedBinding(value: Row): Binding {
  assert.equal(value["schemaVersion"], 1);
  const repository = text(value["repository"]);
  const source = sources[repository];
  assert.ok(source, "The actual reviewed Host source must be bound before execution.");
  const baseline = hostBaselines[repository], paths = hostPaths[repository], diagnosticRef = diagnosticRefs[repository];
  assert.ok(baseline && paths && diagnosticRef, "Only the two finite reviewed Host sources are supported.");
  assert.deepEqual(value["hostBaseline"], baseline);
  assert.deepEqual(value["source"], source);
  assert.equal(value["sourceCohort"], sourceCohort);
  const target = object(value["target"]);
  const authority = object(value["authority"]);
  const controller = object(value["controller"]);
  assert.equal(controller["version"], "0.9.0");
  assert.equal(controller["kernelVersion"], "0.5.2");
  assert.equal(controller["releaseRevision"], "9285758e4bfb0bec9e67d8577162a34c158ef3ca");
  const cohort = text(target["cohortId"]);
  assert.match(cohort, /^docs-[a-z0-9][a-z0-9.-]{0,127}$/u);
  return {
    repository, source, cohort, authority: sha(authority["revision"]),
    hostBaseline: baseline, hostPaths: paths, diagnosticRef,
    registryBlob: sha(authority["registryBlob"]), registryDigest: digest(authority["registryDigest"]),
    recordDigest: digest(target["recordDigest"]), eventDigest: digest(target["qualificationEventDigest"]),
    closureDigest: digest(target["runtimeClosureDigest"]),
    controllerIntegrity: integrity(controller["integrity"]), kernelIntegrity: integrity(controller["kernelIntegrity"]),
  };
}
function commandRunner(evidence: string): Run {
  let sequence = 0;
  return async (label, executable, args, cwd, expected = 0) => {
    assert.match(label, /^[a-z0-9-]+$/u);
    const startedAt = new Date().toISOString();
    const result = await new Promise<Result>((complete) => {
      execFile(executable, args, {
        cwd, env: { ...process.env }, encoding: "utf8", maxBuffer: 32 * 1024 * 1024,
        timeout: 30 * 60 * 1000,
      }, (error, stdout, stderr) => complete({
        code: error === null ? 0 : typeof error.code === "number" ? error.code : null,
        signal: error?.signal ?? null, error: error?.message ?? null, stdout, stderr,
      }));
    });
    const name = String(++sequence).padStart(3, "0") + "-" + label;
    await saveJson(join(evidence, "commands", name + ".json"), {
      executable, args, cwd, startedAt, finishedAt: new Date().toISOString(), ...result,
    });
    assert.equal(result.signal, null, label + " received a signal.");
    assert.equal(result.code, expected, label + ": " + result.stderr.slice(-4000) + result.stdout.slice(-4000));
    return result;
  };
}
async function git(context: Context, label: string, args: string[], root = context.consumer): Promise<string> {
  return (await context.run(label, "git", args, root)).stdout.trim();
}
async function identity(root: string): Promise<Row> {
  const info = await lstat(root, { bigint: true });
  assert.ok(info.isDirectory() && !info.isSymbolicLink());
  assert.equal(await realpath(root), root);
  return { root, device: info.dev.toString(), inode: info.ino.toString(), birthtimeNs: info.birthtimeNs.toString() };
}
async function assertRoot(context: Context): Promise<void> {
  assert.deepEqual(await identity(context.consumer), context.rootIdentity);
}
function contained(root: string, path: string): string {
  assert.ok(path.length > 0 && !isAbsolute(path) && !path.includes("\\") && !path.includes("\0"));
  assert.ok(!path.split("/").some((part) => part === "" || part === "." || part === ".."));
  const actual = resolve(root, path);
  assert.ok(actual.startsWith(root + sep));
  return actual;
}
async function fileFact(root: string, path: string): Promise<FileFact> {
  const location = contained(root, path);
  const info = await lstat(location, { bigint: true });
  assert.ok(info.isFile() || info.isSymbolicLink(), "Unexpected source object: " + path);
  const bytes = info.isSymbolicLink() ? await readlink(location, { encoding: "buffer" }) : await readFile(location);
  const after = await lstat(location, { bigint: true });
  for (const field of ["dev", "ino", "size", "mtimeNs", "ctimeNs"] as const) assert.equal(after[field], info[field]);
  return { path, kind: info.isFile() ? "file" : "symlink", mode: Number(info.mode & 0o777n), digest: sha256(bytes) };
}
async function snapshot(context: Context, label: string): Promise<Snapshot> {
  await assertRoot(context);
  const raw = (await context.run(label + "-paths", "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], context.consumer)).stdout;
  const paths = [...new Set(raw.split("\0").filter(Boolean))].toSorted();
  assert.ok(paths.length > 0 && paths.length <= 20000);
  const files: FileFact[] = [];
  for (const path of paths) files.push(await fileFact(context.consumer, path));
  const value = {
    revision: await git(context, label + "-head", ["rev-parse", "HEAD"]),
    tree: await git(context, label + "-tree", ["rev-parse", "HEAD^{tree}"]),
    status: (await context.run(label + "-status", "git",
      ["status", "--porcelain=v1", "-z", "--untracked-files=all"], context.consumer)).stdout,
    index: sha256((await context.run(label + "-index", "git", ["ls-files", "--stage", "-z"], context.consumer)).stdout),
    files,
  };
  await assertRoot(context);
  await saveJson(join(context.evidence, "inventories", label + ".json"), value);
  return value;
}
async function boundedGet(context: Context, label: string, url: string, maximum: number): Promise<Buffer> {
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(60_000) });
  assert.equal(response.status, 200, label + " HTTP status");
  assert.ok(response.body);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    assert.ok(size <= maximum, label + " exceeds bound");
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  await writeFile(join(context.evidence, "inputs", label), bytes, { flag: "wx", mode: 0o600 });
  return bytes;
}
async function publishedArchive(context: Context, name: string, version: string, expected: string): Promise<void> {
  const stem = name.split("/")[1]!;
  const metadata = json(await boundedGet(context, stem + "-metadata.json",
    "https://registry.npmjs.org/" + encodeURIComponent(name) + "/" + version, 2 * 1024 * 1024));
  assert.equal(metadata["name"], name);
  assert.equal(metadata["version"], version);
  const dist = object(metadata["dist"]);
  assert.equal(dist["integrity"], expected);
  const url = "https://registry.npmjs.org/" + name + "/-/" + stem + "-" + version + ".tgz";
  assert.equal(dist["tarball"], url);
  const bytes = await boundedGet(context, stem + "-" + version + ".tgz", url, 32 * 1024 * 1024);
  assert.equal("sha512-" + createHash("sha512").update(bytes).digest("base64"), expected);
}
async function prepareController(context: Context): Promise<void> {
  const registry = await boundedGet(context, "central-qualified-registry.json",
    "https://raw.githubusercontent.com/agent-teams-ai/.github/" + context.binding.authority + "/governance/docs-qualified-cohorts.json",
    2 * 1024 * 1024);
  assert.equal(sha256(registry), context.binding.registryDigest);
  assert.equal(createHash("sha1").update("blob " + registry.length + "\0").update(registry).digest("hex"),
    context.binding.registryBlob);
  await publishedArchive(context, "@agent-teams/docs-protocol-agent-teams", "0.9.0", context.binding.controllerIntegrity);
  await publishedArchive(context, "@agent-teams/repository-mutation", "0.5.2", context.binding.kernelIntegrity);
  const root = join(context.root, "controller");
  await mkdir(root);
  await saveJson(join(root, "package.json"), {
    name: "disposable-retained-controller", private: true, type: "module", packageManager: "pnpm@11.20.0",
    dependencies: { "@agent-teams/docs-protocol-agent-teams": "0.9.0", "@agent-teams/repository-mutation": "0.5.2" },
  });
  await context.run("controller-install", context.node24, [context.corepack, "pnpm@11.20.0", "install",
    "--ignore-scripts", "--ignore-pnpmfile", "--engine-strict", "--strict-peer-dependencies",
    "--registry=https://registry.npmjs.org/"], root);
  for (const [name, version] of [["docs-protocol-agent-teams", "0.9.0"], ["repository-mutation", "0.5.2"]]) {
    const manifest = await readJson(join(root, "node_modules/@agent-teams", name!, "package.json"));
    assert.equal(manifest["name"], "@agent-teams/" + name);
    assert.equal(manifest["version"], version);
  }
  context.controller = await realpath(join(root, "node_modules/@agent-teams/docs-protocol-agent-teams"));
  const yaml: unknown = createRequire(join(context.controller, "package.json"))("yaml");
  const parse = object(yaml)["parse"];
  assert.ok(typeof parse === "function");
  const lockBytes = await readFile(join(root, "pnpm-lock.yaml"));
  const parsedLock: unknown = parse(lockBytes.toString("utf8"), { uniqueKeys: true });
  const lock = object(parsedLock), packages = object(lock["packages"]);
  assert.equal(String(lock["lockfileVersion"]), "9.0");
  const imported = object(object(object(lock["importers"])["."])["dependencies"]);
  for (const [name, version, expected] of [
    ["@agent-teams/docs-protocol-agent-teams", "0.9.0", context.binding.controllerIntegrity],
    ["@agent-teams/repository-mutation", "0.5.2", context.binding.kernelIntegrity],
  ] as const) {
    const coordinate = object(imported[name]);
    assert.equal(coordinate["specifier"], version); assert.equal(coordinate["version"], version);
    assert.equal(object(object(packages[name + "@" + version])["resolution"])["integrity"], expected);
  }
  await writeFile(join(context.evidence, "inputs", "controller-pnpm-lock.yaml"), lockBytes, { flag: "wx" });
}
async function manifestObservation(path: string): Promise<{ fact: Row; bytes: Buffer }> {
  const canonical = await realpath(path);
  assert.equal(canonical, path);
  const before = await lstat(canonical, { bigint: true });
  assert.ok(before.isFile() && !before.isSymbolicLink() && before.size > 0n && before.size <= 1024n * 1024n);
  const bytes = await readFile(canonical), after = await lstat(canonical, { bigint: true });
  for (const field of ["dev", "ino", "birthtimeNs", "mtimeNs", "ctimeNs", "size", "nlink", "mode"] as const) {
    assert.equal(after[field], before[field]);
  }
  assert.equal(BigInt(bytes.length), before.size);
  const manifest = json(bytes);
  return { bytes, fact: {
    path: canonical, name: text(manifest["name"]), version: text(manifest["version"]), digest: sha256(bytes),
    device: before.dev.toString(), inode: before.ino.toString(), birthtimeNs: before.birthtimeNs.toString(),
    mtimeNs: before.mtimeNs.toString(), ctimeNs: before.ctimeNs.toString(),
    size: before.size.toString(), nlink: before.nlink.toString(), mode: Number(before.mode & 0o777n),
  } };
}
async function retainedManifestObservations(context: Context, controller: string) {
  const kernelManifest = createRequire(join(controller, "package.json"))
    .resolve("@agent-teams/repository-mutation/package.json");
  const observations = [
    await manifestObservation(join(controller, "package.json")), await manifestObservation(kernelManifest),
  ];
  for (const [index, [name, version]] of [
    ["@agent-teams/docs-protocol-agent-teams", "0.9.0"], ["@agent-teams/repository-mutation", "0.5.2"],
  ].entries()) {
    const fact = observations[index]!.fact;
    assert.equal(fact["name"], name); assert.equal(fact["version"], version);
    assert.ok(!text(fact["path"]).startsWith(context.consumer + sep));
  }
  return observations;
}
async function copyRetainedController(context: Context, original: Snapshot): Promise<void> {
  const originalController = context.controller;
  const before = await retainedManifestObservations(context, originalController);
  const consumerBefore = await manifestObservation(join(context.consumer, "package.json"));
  const observation = {
    phase: "default-retained-controller-before-public-prepare", defaultController: originalController,
    manifests: before.map((entry) => entry.fact), consumerManifest: consumerBefore.fact,
    consumerUnchanged: true, targetLockQualified: false, lifecycleQualified: false,
  };
  await saveJson(join(context.evidence, "inputs", "default-controller-file-observations.json"), observation);
  console.log("RETAINED_CONTROLLER_FILES_V1 " + JSON.stringify(observation));
  assert.equal(consumerBefore.fact["nlink"], "1");
  const source = join(context.root, "controller"), copied = join(context.root, "controller-copy");
  await mkdir(copied);
  const inputs = new Map<string, Buffer>();
  for (const path of ["package.json", "pnpm-lock.yaml"]) {
    const bytes = await readFile(join(source, path)); inputs.set(path, bytes);
    await writeFile(join(copied, path), bytes, { flag: "wx", mode: 0o644 });
  }
  try {
    await context.run("controller-copy-install", context.node24,
      [context.corepack, "pnpm@11.20.0", "install", "--frozen-lockfile", "--package-import-method=copy",
        "--ignore-scripts", "--ignore-pnpmfile", "--engine-strict", "--strict-peer-dependencies",
        "--verify-store-integrity", "--registry=https://registry.npmjs.org/"], copied);
    for (const [path, bytes] of inputs) {
      assert.deepEqual(await readFile(join(source, path)), bytes);
      assert.deepEqual(await readFile(join(copied, path)), bytes);
    }
    const controller = await realpath(join(copied, "node_modules/@agent-teams/docs-protocol-agent-teams"));
    const after = await retainedManifestObservations(context, controller);
    for (const [index, entry] of after.entries()) {
      assert.equal(entry.fact["nlink"], "1");
      assert.deepEqual(entry.bytes, before[index]!.bytes);
      assert.equal(entry.fact["digest"], before[index]!.fact["digest"]);
      assert.notEqual(entry.fact["path"], before[index]!.fact["path"]);
      assert.ok(text(entry.fact["path"]).startsWith(copied + sep));
    }
    assert.deepEqual(await retainedManifestObservations(context, originalController), before);
    assert.deepEqual(await manifestObservation(join(context.consumer, "package.json")), consumerBefore);
    const result = {
      phase: "fresh-frozen-copy-controller-before-public-prepare",
      manifests: after.map((entry) => entry.fact), consumerManifest: consumerBefore.fact,
      sourceManifestDigest: sha256(inputs.get("package.json")!),
      sourceLockDigest: sha256(inputs.get("pnpm-lock.yaml")!),
      controllerIntegrity: context.binding.controllerIntegrity, kernelIntegrity: context.binding.kernelIntegrity,
      defaultControllerUnchanged: true, consumerUnchanged: true, lifecycleQualified: false,
    };
    await saveJson(join(context.evidence, "inputs", "copy-controller-file-observations.json"), result);
    console.log("RETAINED_CONTROLLER_FILES_V1 " + JSON.stringify(result));
    context.controller = controller;
  } finally {
    assert.deepEqual(await snapshot(context, "after-controller-copy"), original);
  }
}
async function prepareSelectedTargetLock(context: Context, original: Snapshot): Promise<void> {
  const closureUrl = "https://raw.githubusercontent.com/agent-teams-ai/.github/" + context.binding.authority
    + "/governance/docs-runtime-closures/sha256-" + context.binding.closureDigest.slice(7) + ".json";
  const closureBytes = await boundedGet(context, "qualified-runtime-closure.json", closureUrl, 2 * 1024 * 1024);
  try {
    context.selectedTargetLock = await buildSelectedTargetLock({
      binding: context.binding, controller: context.controller,
      sourcePath: join(context.consumer, "pnpm-lock.yaml"), output: join(context.evidence, "inputs"),
      registryBytes: await readFile(join(context.evidence, "inputs", "central-qualified-registry.json")),
      closureBytes, closureUrl,
    });
  } finally {
    assert.deepEqual(await snapshot(context, "after-target-lock-construction"), original);
  }
}
async function barrier(context: Context, label: string): Promise<void> {
  const script = "import {inspectKnownFileTransactionBarrier} from '@agent-teams/repository-mutation';"
    + "console.log(JSON.stringify(await inspectKnownFileTransactionBarrier({consumerRoot:process.argv[1]})));";
  const result = await context.run(label + "-barrier", context.node24,
    ["--input-type=module", "--eval", script, context.consumer], join(context.root, "controller-copy"));
  assert.equal(json(result.stdout)["state"], "idle");
}
function image(value: unknown): Image {
  const row = object(value);
  const contentBase64 = text(row["contentBase64"]);
  assert.equal(Buffer.from(contentBase64, "base64").toString("base64"), contentBase64);
  const mode = row["mode"];
  assert.ok(mode === 0o644 || mode === 0o755);
  const valueDigest = digest(row["digest"]);
  assert.equal(sha256(Buffer.from(contentBase64, "base64")), valueDigest);
  assert.equal(row["size"], Buffer.from(contentBase64, "base64").length);
  return { contentBase64, mode, digest: valueDigest };
}
function operations(value: unknown): Operation[] {
  const rows = array(object(value)["operations"]);
  assert.ok(rows.length > 0 && rows.length <= 9);
  const values = rows.map((value) => {
    const row = object(value), precondition = object(row["precondition"]);
    assert.equal(precondition["state"], "known-file");
    const preimages = array(precondition["acceptedPreimages"]);
    assert.equal(preimages.length, 1);
    const path = text(row["path"]);
    assert.ok(managedPaths.has(path), "Plan operation exceeds the exact published managed scope: " + path);
    return { path, before: image(preimages[0]), after: image(row["postimage"]) };
  });
  assert.equal(new Set(values.map((row) => row.path)).size, values.length);
  return values;
}
async function assertImages(context: Context, selected: Selection, source: boolean): Promise<void> {
  for (const entry of selected.operations) {
    const expected = source ? entry.before : entry.after;
    const path = contained(context.consumer, entry.path);
    assert.deepEqual(await readFile(path), Buffer.from(expected.contentBase64, "base64"));
    assert.equal((await lstat(path)).mode & 0o777, expected.mode);
  }
}
function targetBinding(value: unknown, binding: Binding): void {
  const cohort = object(value);
  assert.equal(cohort["schemaVersion"], 3);
  assert.equal(cohort["cohortId"], binding.cohort);
  assert.equal(cohort["recordDigest"], binding.recordDigest);
  assert.equal(cohort["qualificationEventDigest"], binding.eventDigest);
  const runtime = object(cohort["runtime"]);
  assert.equal(runtime["selectedLane"], "node-26-managed-qualified");
  assert.deepEqual(runtime["qualificationRuntime"], {
    nodeVersion: "26.12.1", pnpmVersion: "11.20.0", platform: "linux", architecture: "x64",
  });
  assert.deepEqual(runtime["runtimeClosure"], {
    domain: "agent-teams.docs-runtime-closure/v2", digest: binding.closureDigest,
  });
  assert.ok(array(cohort["upgradeFrom"]).includes(sourceCohort));
  assert.ok(array(cohort["rollbackTo"]).includes(sourceCohort));
  const packages = object(cohort["packages"]);
  const expected = { repositoryMutation: "0.5.2", documentAuthoring: "0.3.9", docsProtocol: "0.7.0",
    docsProtocolAgentTeams: "0.9.0", engineeringFoundation: "4.2.0" };
  assert.deepEqual(Object.keys(packages).toSorted(), Object.keys(expected).toSorted());
  for (const [name, version] of Object.entries(expected)) assert.equal(object(packages[name])["version"], version);
  assert.equal(object(packages["docsProtocolAgentTeams"])["integrity"], binding.controllerIntegrity);
  assert.equal(object(packages["repositoryMutation"])["integrity"], binding.kernelIntegrity);
}
async function cli(context: Context, label: string, args: string[], expected = 0): Promise<Row> {
  await assertRoot(context);
  const result = await context.run(label, context.node24,
    [join(context.controller, "dist/cli.js"), ...args, "--consumer", context.consumer, "--json"],
    context.consumer, expected);
  await assertRoot(context);
  const value = json(result.stdout);
  assert.equal(value["schemaVersion"], 1);
  return value;
}
async function prepare(context: Context, label: string): Promise<Selection> {
  const targetLock = context.selectedTargetLock;
  assert.ok(targetLock);
  assert.deepEqual(await readFile(targetLock.path), targetLock.bytes);
  const proof = join(context.root, "proofs", label + ".json");
  const result = await cli(context, label, ["upgrade", "--to", context.binding.cohort,
    "--authority-revision", context.binding.authority, "--source-generation", "2", "--target-generation", "3",
    "--prepare", "--restoration-proof", proof,
    "--target-lockfile", targetLock.path, "--target-lockfile-sha256", targetLock.digest]);
  assert.deepEqual(await readFile(targetLock.path), targetLock.bytes);
  assert.equal(result["outcome"], "prepared");
  assert.deepEqual(result["issues"], []);
  const retained = object(result["preparation"]);
  assert.equal(retained["path"], proof + ".prepared");
  const path = text(retained["path"]), bytes = await readFile(path), expected = digest(retained["digest"]);
  assert.equal(sha256(bytes), expected);
  const value = json(bytes);
  assert.equal(value["schemaVersion"], 1);
  assert.equal(value["protocol"], "agent-teams.managed-generation3-preparation/v1");
  assert.equal(value["sourceGeneration"], 2); assert.equal(value["targetGeneration"], 3);
  assert.equal(value["sourceRevision"], context.binding.source.revision);
  assert.equal(value["sourceTree"], context.binding.source.tree);
  assert.equal(value["initialProofPath"], proof);
  assert.deepEqual(value["consumer"], { ...context.rootIdentity, repository: {
    provider: "github", id: context.binding.source.id, nameWithOwner: context.binding.repository,
  } });
  assert.equal(object(value["sourceCohort"])["cohortId"], sourceCohort);
  targetBinding(value["targetCohort"], context.binding);
  assert.equal(object(value["controller"])["version"], "0.9.0");
  assert.equal(object(value["kernel"])["version"], "0.5.2");
  const selected = { path, digest: expected, bytes, proof, value, operations: operations(value["plan"]) };
  const lockOperation = selected.operations.find((entry) => entry.path === "pnpm-lock.yaml");
  assert.ok(lockOperation);
  assert.equal(lockOperation.after.digest, targetLock.digest);
  assert.deepEqual(Buffer.from(lockOperation.after.contentBase64, "base64"), targetLock.bytes);
  await assertImages(context, selected, true);
  await barrier(context, label);
  return selected;
}
function finalizeArguments(context: Context, selected: Selection, expected = selected.digest): string[] {
  return ["finalize", "--from", sourceCohort, "--to", context.binding.cohort,
    "--source-generation", "2", "--target-generation", "3", "--preparation", selected.path,
    "--expect", expected, "--proof", selected.proof];
}
function receipt(result: Row, selected: Selection, replay: boolean): void {
  assert.equal(result["outcome"], "upgraded");
  assert.deepEqual(result["issues"], []);
  const observed = object(result["receipt"]);
  assert.equal(observed["planDigest"], object(selected.value["plan"])["planDigest"]);
  assert.equal(observed["outcome"], replay ? "already-satisfied" : "applied");
  const actual = array(observed["operations"]).map(object).map((row) => ({
    path: row["path"], outcome: row["outcome"], resultDigest: row["resultDigest"],
  }));
  assert.deepEqual(actual, selected.operations.map((row) => ({
    path: row.path, outcome: replay ? "already-satisfied" : "replaced", resultDigest: row.after.digest,
  })));
}
function assertRefusal(result: Row, message: string): void {
  assert.equal(result["command"], "consumer.finalize");
  assert.equal(result["outcome"], "blocked");
  assert.deepEqual(result["issues"], [{
    code: "DOCS_CONSUMER_EXECUTION_FAILURE", severity: "error", subject: "finalize", message,
  }]);
}
async function absent(path: string): Promise<void> {
  await assert.rejects(lstat(path), { code: "ENOENT" });
}
async function targetCheck(context: Context, label: string, sourceManifest: Row): Promise<void> {
  const manifest = await readJson(join(context.consumer, "package.json"));
  assert.equal(manifest["packageManager"], "pnpm@11.20.0");
  assert.equal(object(manifest["engines"])["node"], object(sourceManifest["engines"])["node"]);
  assert.equal(await readFile(join(context.consumer, ".node-version"), "utf8"), "26.12.1\n");
  const profile = await readJson(join(context.consumer, profilePath));
  assert.equal(profile["schemaVersion"], 4);
  targetBinding(profile["cohort"], context.binding);
  const result = await context.run(label + "-current", context.node26,
    [join(context.consumer, "node_modules/@agent-teams/docs-protocol-agent-teams/dist/cli.js"),
      "check", "--consumer", context.consumer, "--json"], context.consumer);
  const observed = json(result.stdout);
  assert.equal(observed["outcome"], "current"); assert.deepEqual(observed["issues"], []);
  await barrier(context, label);
}
async function targetEvidence(context: Context, label: string, original: Snapshot, selected: Selection): Promise<Snapshot> {
  await assertImages(context, selected, false);
  const observed = await snapshot(context, label);
  assert.equal(observed.revision, original.revision); assert.equal(observed.tree, original.tree);
  assert.equal(observed.index, original.index);
  const originalByPath = new Map(original.files.map((entry) => [entry.path, entry]));
  assert.deepEqual(observed.files.map((entry) => entry.path), original.files.map((entry) => entry.path));
  const changed = observed.files.filter((entry) =>
    JSON.stringify(entry) !== JSON.stringify(originalByPath.get(entry.path))).map((entry) => entry.path).toSorted();
  assert.deepEqual(changed, selected.operations.map((entry) => entry.path).toSorted());
  await writeFile(join(context.evidence, "inputs", label + "-pnpm-lock.yaml"),
    await readFile(join(context.consumer, "pnpm-lock.yaml")), { flag: "wx" });
  const diff = await context.run(label + "-diff", "git", ["diff", "--no-ext-diff", "--no-textconv", "--binary", "HEAD", "--"], context.consumer);
  await writeFile(join(context.evidence, "inputs", label + ".patch"), diff.stdout, { flag: "wx" });
  return observed;
}
async function exportPortablePostimages(context: Context, selected: Selection): Promise<string> {
  await assertImages(context, selected, false);
  const files: { path: string; bytes: Buffer; mode: string; preimageDigest: string }[] = [];
  for (const operation of selected.operations) {
    assert.ok(managedPaths.has(operation.path));
    const bytes = await readFile(contained(context.consumer, operation.path));
    assert.deepEqual(bytes, Buffer.from(operation.after.contentBase64, "base64"));
    assert.equal(sha256(bytes), operation.after.digest);
    assert.equal((await lstat(contained(context.consumer, operation.path))).mode & 0o777, operation.after.mode);
    assert.ok(bytes.length > 0 && bytes.length <= 2 * 1024 * 1024);
    files.push({ path: operation.path, bytes, mode: operation.after.mode === 0o755 ? "100755" : "100644",
      preimageDigest: operation.before.digest });
  }
  assert.ok(files.reduce((total, file) => total + file.bytes.length, 0) <= 4 * 1024 * 1024);
  const manifest = {
    schemaVersion: 1, kind: "portable-generated-tracked-delta", generatedAt: new Date().toISOString(),
    repository: context.binding.repository, sourceRevision: context.binding.source.revision,
    sourceTree: context.binding.source.tree, cohortId: context.binding.cohort,
    cohortRecordDigest: context.binding.recordDigest, qualificationEventDigest: context.binding.eventDigest,
    authorityRevision: context.binding.authority, physicalEvidenceIsResumeAuthority: false,
    finalNativeGraphQualified: false,
    files: files.map(({ path, bytes, mode, preimageDigest }) => ({
      path, mode, bytes: bytes.length, sha256: sha256(bytes), preimageDigest,
      gitBlob: createHash("sha1").update("blob " + bytes.length + "\0").update(bytes).digest("hex"),
    })),
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + "\n");
  const output = join(context.evidence, "portable-postimages");
  await mkdir(output);
  for (const file of files) {
    const destination = contained(output, file.path);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, file.bytes, { flag: "wx", mode: file.mode === "100755" ? 0o755 : 0o644 });
  }
  await writeFile(join(output, "portable-postimage-manifest.json"), manifestBytes, { flag: "wx" });
  await assertImages(context, selected, false);
  const payloads = [...files.map(({ path, bytes }) => ({ path, bytes })),
    { path: "portable-postimage-manifest.json", bytes: manifestBytes }];
  console.log("MANAGED_POSTIMAGE_TRANSFER_BEGIN_V1 files=" + payloads.length + " manifest=" + sha256(manifestBytes));
  for (const [index, file] of payloads.entries()) {
    const encoded = file.bytes.toString("base64"), count = Math.ceil(encoded.length / 4096);
    console.log("MANAGED_POSTIMAGE_FILE_BEGIN_V1 " + index + " " + Buffer.from(file.path).toString("base64")
      + " " + file.bytes.length + " " + sha256(file.bytes) + " " + count);
    for (let part = 0; part < count; part++) {
      console.log("MANAGED_POSTIMAGE_FILE_CHUNK_V1 " + index + " " + part + " "
        + encoded.slice(part * 4096, (part + 1) * 4096));
    }
    console.log("MANAGED_POSTIMAGE_FILE_END_V1 " + index + " " + sha256(file.bytes));
  }
  console.log("MANAGED_POSTIMAGE_TRANSFER_END_V1 files=" + payloads.length + " manifest=" + sha256(manifestBytes));
  return sha256(manifestBytes);
}
async function hostGitImage(context: Context, revision: string, path: string, label: string): Promise<Buffer> {
  const entry = await git(context, label + "-mode", ["ls-tree", revision, "--", path]);
  const match = /^100644 blob ([a-f0-9]{40})\t(.+)$/u.exec(entry);
  assert.ok(match, "Host source images must remain ordinary non-executable tracked files.");
  assert.equal(match[2], path);
  const bytes = Buffer.from((await context.run(label + "-bytes", "git", ["show", revision + ":" + path],
    context.consumer)).stdout);
  assert.ok(bytes.length > 0 && bytes.length <= 2 * 1024 * 1024);
  assert.equal(createHash("sha1").update("blob " + bytes.length + "\0").update(bytes).digest("hex"), match[1]);
  return bytes;
}
async function hostSourceImages(context: Context, original: Snapshot): Promise<HostImage[]> {
  const baseline = context.binding.hostBaseline, paths = context.binding.hostPaths;
  assert.deepEqual([...paths].toSorted(), paths);
  assert.equal(new Set(paths).size, paths.length);
  await git(context, "host-baseline-ancestor", ["merge-base", "--is-ancestor", baseline.revision,
    context.binding.source.revision]);
  assert.equal(await git(context, "host-baseline-tree", ["rev-parse", baseline.revision + "^{tree}"]), baseline.tree);
  assert.equal(await git(context, "host-finite-file-delta", ["diff", "--name-status", "--no-renames",
    baseline.revision, context.binding.source.revision, "--"]), paths.map((path) => "M\t" + path).join("\n"));
  const images: HostImage[] = [];
  for (const [index, path] of paths.entries()) {
    const before = await hostGitImage(context, baseline.revision, path, "host-original-" + index);
    const after = await hostGitImage(context, context.binding.source.revision, path, "host-source-" + index);
    assert.notEqual(sha256(before), sha256(after), "Every listed Host path must have an actual source change.");
    assert.deepEqual(await readFile(contained(context.consumer, path)), after);
    const beforeFact: FileFact = { path, kind: "file", mode: 0o644, digest: sha256(before) };
    const afterFact: FileFact = { path, kind: "file", mode: 0o644, digest: sha256(after) };
    assert.deepEqual(original.files.find((file) => file.path === path), afterFact);
    for (const [label, bytes] of [["baseline", before], ["source", after]] as const) {
      const target = contained(join(context.evidence, "inputs", "host-" + label), path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes, { flag: "wx", mode: 0o600 });
    }
    images.push({ path, before, after, beforeFact, afterFact });
  }
  assert.deepEqual(await snapshot(context, "host-source-bound"), original);
  return images;
}
async function hostInverseAndReapply(context: Context, original: Snapshot, images: HostImage[]): Promise<Row> {
  const baseline = context.binding.hostBaseline, paths = context.binding.hostPaths;
  assert.deepEqual(images.map((image) => image.path), paths);
  for (const image of images) {
    assert.equal(sha256(image.before), image.beforeFact.digest);
    assert.equal(sha256(image.after), image.afterFact.digest);
    assert.deepEqual(await fileFact(context.consumer, image.path), image.afterFact);
    assert.deepEqual(await readFile(contained(context.consumer, image.path)), image.after);
  }
  await git(context, "host-inverse-working-tree", ["restore", "--source", baseline.revision,
    "--worktree", "--", ...paths]);
  const byPath = new Map(images.map((image) => [image.path, image]));
  const inverse: Snapshot = {
    ...original, status: paths.map((path) => " M " + path + "\0").join(""),
    files: original.files.map((file) => byPath.get(file.path)?.beforeFact ?? file),
  };
  for (const image of images) assert.deepEqual(await readFile(contained(context.consumer, image.path)), image.before);
  assert.deepEqual(await snapshot(context, "host-original-working-tree"), inverse);
  await context.run("host-original-frozen-strict-install", "/usr/bin/env",
    ["PATH=" + dirname(context.node24) + ":" + text(process.env["PATH"]), context.node24, context.corepack,
      "pnpm@" + context.binding.source.pnpm, "install", "--frozen-lockfile", "--engine-strict",
      "--strict-peer-dependencies", "--ignore-scripts", "--ignore-pnpmfile", "--package-import-method=copy",
      "--verify-store-integrity", "--registry=https://registry.npmjs.org/"], context.consumer);
  for (const image of images) assert.deepEqual(await readFile(contained(context.consumer, image.path)), image.before);
  assert.deepEqual(await snapshot(context, "host-original-after-strict-install"), inverse);
  await git(context, "host-reapply-working-tree", ["restore", "--source", context.binding.source.revision,
    "--worktree", "--", ...paths]);
  for (const image of images) assert.deepEqual(await readFile(contained(context.consumer, image.path)), image.after);
  assert.deepEqual(await snapshot(context, "host-refreshed-reapplied"), original);
  const report = {
    baseline, refreshedSource: context.binding.source,
    files: images.map(({ path, beforeFact, afterFact }) => ({ path, before: beforeFact, after: afterFact })),
    sourceInstallNode: "24.22.3", sourceInstallPnpm: context.binding.source.pnpm, sourceFrozenStrictInstall: "passed",
    originalWorkingTreeBytesAndModes: "exact", heldHeadTreeAndIndex: "refreshed-source-H",
    cleanBaselineGitIdentityClaimed: false, refreshedSourceReapply: "exact-clean-tracked-state",
    physicalRootIdentity: "unchanged", ignoredNodeModulesByteRestorationClaimed: false,
    oldSourceCompilerExecuted: false, oldSourceManagedCliExecuted: false,
  };
  await saveJson(join(context.evidence, "host-source-round-trip.json"), report);
  console.log("HOST_SOURCE_ROUND_TRIP_V1 " + JSON.stringify(report));
  return report;
}
async function lifecycle(context: Context, original: Snapshot, manifest: Row, hostImages: HostImage[]): Promise<void> {
  const first = await prepare(context, "first-prepare");
  assert.deepEqual(await snapshot(context, "after-prepare"), original);
  const wrong = "sha256:" + (first.digest[7] === "0" ? "1" : "0") + first.digest.slice(8);
  assertRefusal(await cli(context, "wrong-digest-refusal", finalizeArguments(context, first, wrong), 3),
    "Managed restoration: preparation differs from separately selected digest.");
  assert.deepEqual(await snapshot(context, "after-refusal"), original);
  assert.deepEqual(await readFile(first.path), first.bytes);
  await absent(first.proof); await absent(first.proof + ".receipt"); await barrier(context, "after-refusal");
  const activated = await cli(context, "first-finalize", finalizeArguments(context, first));
  receipt(activated, first, false);
  const completion = await readFile(first.proof);
  assert.equal(object(activated["restoration"])["digest"], sha256(completion));
  assert.equal(object(activated["restoration"])["path"], first.proof);
  const completed = json(completion);
  assert.equal(completed["schemaVersion"], 1);
  assert.equal(completed["protocol"], "agent-teams.managed-generation3-completion/v1");
  assert.equal(completed["preparationDigest"], first.digest);
  assert.equal(completed["activation"], "verified-current-v3");
  assert.deepEqual(completed["receipt"], activated["receipt"]);
  const companion = await readFile(first.proof + ".receipt");
  assert.deepEqual(json(companion), { preparationDigest: first.digest, receipt: activated["receipt"] });
  const target = await targetEvidence(context, "first-target", original, first);
  await targetCheck(context, "first-target", manifest);
  const replayed = await cli(context, "fresh-process-replay", finalizeArguments(context, first));
  receipt(replayed, first, true);
  assert.deepEqual(await readFile(first.proof), completion);
  assert.deepEqual(await readFile(first.proof + ".receipt"), companion);
  assert.deepEqual(await snapshot(context, "after-replay"), target);
  const restored = await cli(context, "restore-original", ["restore", "--from", context.binding.cohort,
    "--to", sourceCohort, "--source-generation", "3", "--target-generation", "2",
    "--preparation", first.path, "--expect", first.digest]);
  assert.equal(restored["outcome"], "restored"); assert.deepEqual(restored["issues"], []);
  assert.equal(restored["proofDigest"], first.digest);
  await assertImages(context, first, true);
  assert.deepEqual(await snapshot(context, "restored-source"), original);
  await barrier(context, "restored-source");
  assertRefusal(await cli(context, "completed-selection-refusal", finalizeArguments(context, first), 3),
    "Managed restoration: completed selection cannot silently publish again after rollback.");
  assert.deepEqual(await snapshot(context, "after-completed-refusal"), original);
  assert.deepEqual(await readFile(first.path), first.bytes);
  assert.deepEqual(await readFile(first.proof), completion);
  await barrier(context, "after-completed-refusal");
  const hostSourceRoundTrip = await hostInverseAndReapply(context, original, hostImages);
  assert.deepEqual(await readFile(first.path), first.bytes);
  assert.deepEqual(await readFile(first.proof), completion);
  assert.deepEqual(await readFile(first.proof + ".receipt"), companion);
  const second = await prepare(context, "second-prepare");
  assert.notEqual(second.digest, first.digest);
  assert.deepEqual(await snapshot(context, "after-second-prepare"), original);
  receipt(await cli(context, "second-finalize", finalizeArguments(context, second)), second, false);
  await targetCheck(context, "second-target", manifest);
  const final = await targetEvidence(context, "second-target", original, second);
  assert.deepEqual(final, target);
  assert.deepEqual(await readFile(first.path), first.bytes);
  assert.deepEqual(await readFile(first.proof), completion);
  assert.deepEqual(await readFile(first.proof + ".receipt"), companion);
  const portablePostimageManifestDigest = await exportPortablePostimages(context, second);
  assert.deepEqual(await snapshot(context, "exported-target"), final);
  await saveJson(join(context.evidence, "success.json"), {
    outcome: "passed", repository: context.binding.repository, source: context.binding.source,
    target: context.binding.cohort, authorityRevision: context.binding.authority, root: context.rootIdentity,
    firstPreparationDigest: first.digest, secondPreparationDigest: second.digest,
    controller: first.value["controller"], kernel: first.value["kernel"],
    prePublicationWrongDigestRefusal: true, freshProcessReplay: "already-satisfied",
    originalRestoration: "exact-H-tracked-source-images-and-index", completedSelectionReuse: "refused",
    hostSourceRoundTrip,
    freshReapply: "exact-tracked-target-images-and-index", portablePostimageManifestDigest,
    selectedTargetLockDigest: context.selectedTargetLock!.digest,
    inventoryScope: "tracked and non-ignored untracked paths, Git HEAD/tree/index, unchanged physical root",
    ignoredInstallationState: "owner verified installation; not compared byte for byte to the initial checkout",
    interruptedJournalCompensation: "not-executed", finalNativeProductGates: "separate-required",
    artifactResumeAuthority: false,
  });
}
async function prerequisites(context: Context): Promise<{ original: Snapshot; manifest: Row; hostImages: HostImage[] }> {
  assert.equal(process.platform, "linux"); assert.equal(process.arch, "x64");
  assert.equal(process.versions.node, "24.22.3");
  assert.equal(process.env["GITHUB_ACTIONS"], "true");
  assert.equal(process.env["GITHUB_REPOSITORY"], context.binding.repository);
  assert.equal(process.env["GITHUB_REPOSITORY_ID"], context.binding.source.id);
  assert.equal(process.env["GITHUB_EVENT_NAME"], "push");
  assert.equal(process.env["GITHUB_REF"], context.binding.diagnosticRef);
  assert.equal(await git(context, "driver-head", ["rev-parse", "HEAD"], context.driver), process.env["GITHUB_SHA"]);
  const changes = (await git(context, "driver-only-added-files",
    ["diff", "--name-status", "--no-renames", context.binding.source.revision, "HEAD", "--"], context.driver))
    .split("\n").filter(Boolean).map((line) => line.split("\t"));
  assert.deepEqual(changes.map(([status, path]) => [status, path]).sort((a, b) => text(a[1]).localeCompare(text(b[1]))),
    newFiles.map((path) => ["A", path]).sort((a, b) => text(a[1]).localeCompare(text(b[1]))));
  const original = await snapshot(context, "original-source");
  assert.equal(original.revision, context.binding.source.revision);
  assert.equal(original.tree, context.binding.source.tree); assert.equal(original.status, "");
  const profile = await readJson(join(context.consumer, profilePath));
  assert.equal(profile["schemaVersion"], 3);
  assert.deepEqual(profile["repository"], { provider: "github", id: context.binding.source.id, nameWithOwner: context.binding.repository });
  assert.equal(object(profile["cohort"])["cohortId"], sourceCohort);
  const manifest = await readJson(join(context.consumer, "package.json"));
  assert.equal(manifest["packageManager"], "pnpm@" + context.binding.source.pnpm);
  assert.equal(await readFile(join(context.consumer, ".node-version"), "utf8"), "26.11.1\n");
  await writeFile(join(context.evidence, "inputs", "source-pnpm-lock.yaml"), await readFile(join(context.consumer, "pnpm-lock.yaml")), { flag: "wx" });
  assert.equal((await context.run("node24-version", context.node24, ["--version"], context.root)).stdout.trim(), "v24.22.3");
  assert.equal((await context.run("node26-version", context.node26, ["--version"], context.root)).stdout.trim(), "v26.12.1");
  assert.equal((await context.run("corepack-version", context.node24, [context.corepack, "--version"], context.root)).stdout.trim(), "0.36.0");
  const store = await realpath(text(process.env["pnpm_config_store_dir"]));
  assert.ok(store.startsWith(context.root + sep));
  assert.equal(await realpath(text(process.env["COREPACK_HOME"])), join(context.root, "corepack"));
  for (const version of [context.binding.source.pnpm, "11.20.0"]) {
    assert.equal((await context.run("retain-pnpm-" + version.replaceAll(".", "-"), context.node24,
      [context.corepack, "pnpm@" + version, "--version"], context.root)).stdout.trim(), version);
    assert.equal((await context.run("store-pnpm-" + version.replaceAll(".", "-"), context.node24,
      [context.corepack, "pnpm@" + version, "config", "get", "store-dir"], context.root)).stdout.trim(), store);
  }
  const hostImages = await hostSourceImages(context, original);
  return { original, manifest, hostImages };
}
async function main(): Promise<void> {
  const driver = await realpath(fileURLToPath(new URL("../..", import.meta.url)));
  const binding = selectedBinding(await readJson(join(driver, "scripts/diagnostics/docs-retained-lifecycle.binding.json")));
  const root = await realpath(text(process.env["LIFECYCLE_ROOT"]));
  const consumer = await realpath(join(text(process.env["GITHUB_WORKSPACE"]), "consumer"));
  assert.ok(root !== consumer && !root.startsWith(consumer + sep) && !consumer.startsWith(root + sep));
  assert.ok(driver !== consumer && !driver.startsWith(consumer + sep) && !consumer.startsWith(driver + sep));
  assert.ok(root !== driver && !root.startsWith(driver + sep) && !driver.startsWith(root + sep));
  const evidence = join(root, "evidence");
  await mkdir(evidence);
  for (const directory of ["commands", "inventories", "inputs"]) await mkdir(join(evidence, directory));
  await mkdir(join(root, "proofs"));
  const context: Context = {
    binding, driver, consumer, root, evidence, controller: "",
    node24: await realpath(text(process.env["AGENT_TEAMS_DOCS_UPGRADE_NODE24_EXECUTABLE"])),
    node26: await realpath(text(process.env["AGENT_TEAMS_DOCS_UPGRADE_NODE26_EXECUTABLE"])),
    corepack: await realpath(text(process.env["AGENT_TEAMS_DOCS_UPGRADE_COREPACK_ENTRYPOINT"])),
    rootIdentity: await identity(consumer), run: commandRunner(evidence), selectedTargetLock: null,
  };
  try {
    await saveJson(join(evidence, "execution.json"), {
      binding, github: Object.fromEntries(["GITHUB_REPOSITORY", "GITHUB_REPOSITORY_ID", "GITHUB_RUN_ID",
        "GITHUB_RUN_ATTEMPT", "GITHUB_SHA", "GITHUB_EVENT_NAME", "GITHUB_REF"].map((key) => [key, process.env[key]])),
      node24: context.node24, node26: context.node26, corepack: context.corepack,
      controllerCache: process.env["COREPACK_HOME"], pnpmStore: process.env["pnpm_config_store_dir"],
    });
    const { original, manifest, hostImages } = await prerequisites(context);
    await prepareController(context);
    await copyRetainedController(context, original);
    await prepareSelectedTargetLock(context, original);
    await barrier(context, "original-source");
    await lifecycle(context, original, manifest, hostImages);
  } catch (error) {
    await saveJson(join(evidence, "failure.json"), {
      outcome: "failed", message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
      preservePhysicalRoot: context.consumer, evidenceIsPortableResumeAuthority: false,
    });
    throw error;
  }
}
await main();
