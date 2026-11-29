import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";

type Row = Record<string, unknown>;
type Root = { importer: string; section: string; name: string; version: string; locator: string };
type Reachability = {
  snapshots: Set<string>; packages: Set<string>;
  parents: Map<string, string | null>; roots: Map<string, Root>;
};
type Scope = {
  owned: Reachability; foreign: Reachability;
  removableSnapshots: Set<string>; removablePackages: Set<string>;
};
type Document = {
  errors: unknown[]; comment?: string; commentBefore?: string;
  toJS(options: { maxAliasCount: number }): unknown;
  deleteIn(path: string[]): boolean; setIn(path: string[], value: unknown): void;
  getIn(path: string[], keepScalar: boolean): unknown;
  createNode(value: unknown): unknown;
  toString(options: { lineWidth: number; flowCollectionPadding: boolean }): string;
};
type Binding = {
  repository: string; source: { revision: string }; cohort: string;
  recordDigest: string; eventDigest: string; closureDigest: string; authority: string; registryDigest: string;
};
export type SelectedTargetLock = { path: string; digest: string; bytes: Buffer };
type Request = {
  binding: Binding; controller: string; sourcePath: string; output: string;
  registryBytes: Buffer; closureBytes: Buffer; closureUrl: string;
};

const names = ["@agent-teams/docs-protocol", "@agent-teams/docs-protocol-agent-teams",
  "@agent-teams/engineering-foundation"] as const;
const sections = ["dependencies", "devDependencies", "optionalDependencies"];
const sourceImages: Readonly<Record<string, { revision: string; digest: string }>> = {
  "agent-teams-ai/agent-runtime": {
    revision: "be8a55df3f5cf177a08fe7e2c5492c957872cbaf",
    digest: "sha256:ae6ce482856d1e084d3375e0814fb418140cec975d8740259a266620c64b5a69",
  },
  "agent-teams-ai/agent-teams-token": {
    revision: "8ca6627167bfbc2ffa6be93be1e58b48be94536f",
    digest: "sha256:466dc511e2de39e845e630cfd1e33aa5954b45c04f0b4e4800e79a28869ba326",
  },
};
const hash = (value: Uint8Array | string): string =>
  "sha256:" + createHash("sha256").update(value).digest("hex");
const row = (value: unknown): Row => {
  assert.ok(value !== null && typeof value === "object" && !Array.isArray(value));
  return value as Row;
};
const list = (value: unknown): unknown[] => { assert.ok(Array.isArray(value)); return value; };
const string = (value: unknown): string => { assert.equal(typeof value, "string"); return value as string; };
const physical = (key: string): string => key.split("(", 1)[0]!;
function canonical(value: unknown): string {
  const sorted = (item: unknown): unknown => Array.isArray(item) ? item.map(sorted)
    : item !== null && typeof item === "object"
      ? Object.fromEntries(Object.entries(row(item)).toSorted(([a], [b]) => a.localeCompare(b))
        .map(([key, child]) => [key, sorted(child)])) : item;
  const result = JSON.stringify(sorted(value));
  assert.ok(typeof result === "string");
  return result;
}
function locator(lock: Row, name: string, version: string): string {
  return Object.hasOwn(row(lock["snapshots"]), version) ? version : name + "@" + version;
}
function walk(lock: Row, roots: Root[]): Reachability {
  const snapshots = row(lock["snapshots"]);
  const result: Reachability = {
    snapshots: new Set(), packages: new Set(), parents: new Map(), roots: new Map(),
  };
  const pending = roots.map((root) => ({ key: root.locator, parent: null as string | null, root }));
  while (pending.length > 0) {
    const current = pending.shift()!;
    if (result.snapshots.has(current.key)) continue;
    if (!Object.hasOwn(snapshots, current.key)) {
      assert.ok(current.key.slice(current.key.indexOf("@", 1) + 1).startsWith("link:")
        || current.root.version.startsWith("link:") && current.parent === null,
      "Unexpected unresolved source graph locator: " + current.key);
      continue;
    }
    assert.ok(result.snapshots.size < 8192, "Source graph exceeds the accepted bounded scope.");
    result.snapshots.add(current.key); result.packages.add(physical(current.key));
    result.parents.set(current.key, current.parent); result.roots.set(current.key, current.root);
    assert.ok(Object.hasOwn(row(lock["packages"]), physical(current.key)));
    const snapshot = row(snapshots[current.key]);
    for (const section of ["dependencies", "optionalDependencies"]) {
      for (const [name, value] of Object.entries(row(snapshot[section] ?? {}))) {
        pending.push({ key: locator(lock, name, string(value)), parent: current.key, root: current.root });
      }
    }
  }
  return result;
}
function scope(lock: Row): Scope {
  const owned: Root[] = [], foreign: Root[] = [];
  for (const [importer, value] of Object.entries(row(lock["importers"]))) {
    for (const section of sections) {
      for (const [name, binding] of Object.entries(row(row(value)[section] ?? {}))) {
        const version = string(row(binding)["version"]);
        const root = { importer, section, name, version, locator: locator(lock, name, version) };
        (importer === "." && section === "devDependencies" && (names as readonly string[]).includes(name)
          ? owned : foreign).push(root);
      }
    }
  }
  assert.deepEqual(owned.map((entry) => entry.name).toSorted(), [...names].toSorted());
  const managed = walk(lock, owned), preserved = walk(lock, foreign);
  return {
    owned: managed, foreign: preserved,
    removableSnapshots: new Set([...managed.snapshots].filter((key) => !preserved.snapshots.has(key))),
    removablePackages: new Set([...managed.packages].filter((key) => !preserved.packages.has(key))),
  };
}
function foreignProjection(lock: Row, ownership: Scope): Row {
  const value = structuredClone(lock);
  const root = row(row(value["importers"])["."]);
  const dev = row(root["devDependencies"]);
  for (const name of names) delete dev[name];
  for (const importer of Object.values(row(value["importers"]))) {
    for (const section of sections) {
      if (Object.keys(row(row(importer)[section] ?? {})).length === 0) delete row(importer)[section];
    }
  }
  for (const key of ownership.removableSnapshots) delete row(value["snapshots"])[key];
  for (const key of ownership.removablePackages) delete row(value["packages"])[key];
  return value;
}
function witness(reach: Reachability, key: string): unknown {
  if (!reach.snapshots.has(key)) return null;
  const path = [key];
  let current = reach.parents.get(key);
  while (current !== undefined && current !== null) {
    assert.ok(path.length <= 8192);
    path.unshift(current); current = reach.parents.get(current);
  }
  return { root: reach.roots.get(key), path };
}
function qualifiedLock(request: Request): Row {
  assert.equal(hash(request.registryBytes), request.binding.registryDigest);
  assert.equal(request.closureUrl, "https://raw.githubusercontent.com/agent-teams-ai/.github/"
    + request.binding.authority + "/governance/docs-runtime-closures/sha256-"
    + request.binding.closureDigest.slice(7) + ".json");
  assert.equal(hash(request.closureBytes), request.binding.closureDigest);
  const registry = row(JSON.parse(request.registryBytes.toString("utf8")));
  const matches = list(registry["cohorts"]).map(row)
    .filter((entry) => entry["cohort_id"] === request.binding.cohort);
  assert.equal(matches.length, 1);
  const cohort = matches[0]!;
  assert.equal(cohort["cohort_generation"], 3);
  assert.equal(cohort["record_digest"], request.binding.recordDigest);
  const events = list(registry["events"]).map(row).filter((entry) =>
    entry["cohort_id"] === request.binding.cohort && entry["event_digest"] === request.binding.eventDigest);
  assert.equal(events.length, 1); assert.equal(events[0]!["state"], "QUALIFIED");
  const closure = row(JSON.parse(request.closureBytes.toString("utf8")));
  assert.equal(closure["schemaVersion"], 2);
  assert.equal(closure["domain"], "agent-teams.docs-runtime-closure/v2");
  assert.equal(closure["packageManager"], "pnpm@11.20.0");
  const binding = row(cohort["runtime_closure"]);
  assert.equal(binding["digest"], request.binding.closureDigest);
  assert.equal(binding["projection_path"], "governance/docs-runtime-closures/sha256-"
    + request.binding.closureDigest.slice(7) + ".json");
  const coordinates = list(cohort["packages"]).map(row).map((entry) => ({
    name: entry["name"], role: entry["role"], version: entry["version"], integrity: entry["integrity"],
  }));
  assert.equal(coordinates.length, 5); assert.deepEqual(closure["coordinates"], coordinates);
  const lock = row(closure["pnpmLock"]);
  assert.equal(String(lock["lockfileVersion"]), "9.0");
  assert.deepEqual(Object.keys(row(lock["importers"])), ["."]);
  const importer = row(row(lock["importers"])["."]);
  assert.deepEqual(Object.keys(importer), ["devDependencies"]);
  const roots = row(importer["devDependencies"]);
  assert.deepEqual(Object.keys(roots).toSorted(), [...names].toSorted());
  for (const coordinate of coordinates) {
    const name = string(coordinate.name), version = string(coordinate.version);
    assert.equal(row(row(row(lock["packages"])[name + "@" + version])["resolution"])["integrity"],
      coordinate.integrity);
    if (coordinate.role === "direct") assert.deepEqual(roots[name], { specifier: version, version });
    else assert.equal(roots[name], undefined);
  }
  assert.equal(closure["packageCount"], Object.keys(row(lock["snapshots"])).length);
  assert.equal(closure["packageCount"], binding["package_count"]);
  assert.equal(closure["packageCount"], 88);
  return lock;
}
async function yamlParser(controller: string): Promise<(bytes: Buffer) => {
  document: Document; value: Row; isMap: (value: unknown) => boolean;
}> {
  const require = createRequire(join(controller, "package.json"));
  const manifestPath = require.resolve("yaml/package.json");
  const manifest = row(JSON.parse(await readFile(manifestPath, "utf8")));
  assert.equal(manifest["name"], "yaml"); assert.equal(manifest["version"], "2.9.0");
  const api = row(require("yaml") as unknown);
  for (const method of ["parseDocument", "isNode", "isMap", "visit"]) assert.equal(typeof api[method], "function");
  const parseDocument = api["parseDocument"] as (source: string, options: { uniqueKeys: boolean }) => Document;
  const isNode = api["isNode"] as (value: unknown) => boolean;
  const isMap = api["isMap"] as (value: unknown) => boolean;
  const visit = api["visit"] as (document: Document, visitor: (key: unknown, node: unknown) => void) => void;
  return (bytes) => {
    assert.ok(bytes.length > 0 && bytes.length <= 2 * 1024 * 1024);
    const document = parseDocument(new TextDecoder("utf-8", { fatal: true }).decode(bytes), { uniqueKeys: true });
    assert.deepEqual(document.errors, []);
    const comments: string[] = [];
    const collect = (value: unknown): void => {
      for (const key of ["commentBefore", "comment"]) {
        const found = row(value)[key];
        if (typeof found === "string") comments.push(found);
      }
    };
    collect(document);
    visit(document, (_key, node) => { if (isNode(node)) collect(node); });
    // Both reviewed exact source specimens have no comments; no relocation is permitted.
    assert.deepEqual(comments, [], "This finite construction does not support commented source locks.");
    return { document, value: row(document.toJS({ maxAliasCount: 0 })), isMap };
  };
}
function collisionInventory(source: Row, target: Row, ownership: Scope): Row[] {
  const collisions: Row[] = [];
  for (const section of ["snapshots", "packages"] as const) {
    const before = row(source[section]), desired = row(target[section]);
    const removable = section === "snapshots" ? ownership.removableSnapshots : ownership.removablePackages;
    for (const [key, value] of Object.entries(desired)) {
      if (!Object.hasOwn(before, key) || removable.has(key)) continue;
      const left = { ...row(before[key]) }, right = { ...row(value) };
      if (section === "snapshots") { delete left["optional"]; delete right["optional"]; }
      if (canonical(left) === canonical(right)) continue;
      const foreignKey = section === "snapshots" ? key
        : [...ownership.foreign.snapshots].find((entry) => physical(entry) === key);
      collisions.push({
        section, key, ownership: foreignKey !== undefined && ownership.foreign.snapshots.has(foreignKey)
          ? "foreign-reachable" : "retained-orphan",
        existing: before[key], qualified: value,
        foreignWitness: foreignKey === undefined ? null : witness(ownership.foreign, foreignKey),
      });
    }
  }
  return collisions;
}
export async function buildSelectedTargetLock(request: Request): Promise<SelectedTargetLock> {
  const expected = sourceImages[request.binding.repository];
  assert.ok(expected); assert.equal(request.binding.source.revision, expected.revision);
  const sourceBytes = await readFile(request.sourcePath);
  assert.equal(hash(sourceBytes), expected.digest);
  const parse = await yamlParser(request.controller);
  const source = parse(sourceBytes), target = qualifiedLock(request), ownership = scope(source.value);
  const collisions = collisionInventory(source.value, target, ownership);
  const report: Row = {
    schemaVersion: 1, kind: "finite-external-target-lock-construction", repository: request.binding.repository,
    sourceRevision: expected.revision, sourceLockDigest: expected.digest,
    cohortId: request.binding.cohort, recordDigest: request.binding.recordDigest,
    qualificationEventDigest: request.binding.eventDigest, closureDigest: request.binding.closureDigest,
    closureUrl: request.closureUrl, constructionGrantsAuthority: false,
    sourceSnapshots: Object.keys(row(source.value["snapshots"])).length,
    sourceManagedSnapshots: ownership.owned.snapshots.size,
    sourceForeignSnapshots: ownership.foreign.snapshots.size,
    sourceSharedSnapshots: [...ownership.owned.snapshots].filter((key) => ownership.foreign.snapshots.has(key)).length,
    removableSnapshots: [...ownership.removableSnapshots].toSorted(),
    removablePackages: [...ownership.removablePackages].toSorted(),
    targetSnapshots: Object.keys(row(target["snapshots"])).length, collisions,
  };
  const save = async (): Promise<void> => {
    await writeFile(join(request.output, "selected-target-lock-construction.json"),
      JSON.stringify(report, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    console.log("SELECTED_TARGET_LOCK_CONSTRUCTION_V1 " + JSON.stringify(report));
    assert.deepEqual(await readFile(request.sourcePath), sourceBytes);
  };
  if (collisions.length > 0) {
    report["outcome"] = "blocked-retained-graph-collision";
    await save();
    assert.fail("Qualified target graph conflicts with " + collisions.length + " retained source entries.");
  }
  for (const key of ownership.removableSnapshots) assert.ok(source.document.deleteIn(["snapshots", key]));
  for (const key of ownership.removablePackages) assert.ok(source.document.deleteIn(["packages", key]));
  for (const section of ["snapshots", "packages"]) {
    const retained = row(row(source.document.toJS({ maxAliasCount: 0 }))[section]);
    for (const [key, value] of Object.entries(row(target[section]))) {
      // Keep an existing shared/orphan node verbatim, including its original optional flag.
      if (!Object.hasOwn(retained, key)) {
        source.document.setIn([section, key], source.document.createNode(value));
      }
    }
  }
  const roots = row(row(row(target["importers"])["."])["devDependencies"]);
  for (const name of names) source.document.setIn(["importers", ".", "devDependencies", name], roots[name]);
  for (const [key, value] of Object.entries(row(row(source.document.toJS({ maxAliasCount: 0 }))["packages"]))) {
    const resolution = row(row(value)["resolution"]);
    assert.deepEqual(Object.keys(resolution), ["integrity"]);
    assert.match(string(resolution["integrity"]), /^sha512-[A-Za-z0-9+/]{86}==$/u);
    const node = source.document.getIn(["packages", key, "resolution"], true);
    assert.ok(source.isMap(node));
    row(node)["flow"] = true;
  }
  const bytes = Buffer.from(source.document.toString({ lineWidth: 1000, flowCollectionPadding: false }));
  const candidate = parse(bytes).value;
  const beforeForeign = canonical(foreignProjection(source.value, ownership));
  const afterForeign = canonical(foreignProjection(candidate, scope(candidate)));
  report["foreignProjectionBeforeDigest"] = hash(beforeForeign);
  report["foreignProjectionAfterDigest"] = hash(afterForeign);
  if (beforeForeign !== afterForeign) {
    report["outcome"] = "blocked-foreign-projection-drift";
    await save();
    assert.fail("The external candidate changes the accepted foreign projection.");
  }
  assert.equal(String(candidate["lockfileVersion"]), "9.0");
  const path = join(request.output, "selected-target-pnpm-lock.yaml"), digest = hash(bytes);
  await writeFile(path, bytes, { flag: "wx", mode: 0o644 });
  report["outcome"] = "candidate-built-pending-public-prepare";
  report["targetLockDigest"] = digest; report["targetLockBytes"] = bytes.length;
  await save();
  return { path, digest, bytes };
}
