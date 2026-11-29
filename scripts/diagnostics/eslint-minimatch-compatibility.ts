import assert from "node:assert/strict";
import { readFile, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";

type Row = Record<string, unknown>;
type Matcher = { pattern: string; match(path: string, partial?: boolean): boolean };
type MatcherConstructor = new (pattern: string, options: { dot: boolean }) => Matcher;
type LintResult = { errorCount: number; warningCount: number; messages: { ruleId: string | null }[] };
type Linter = {
  lintText(code: string, options: { filePath: string }): Promise<LintResult[]>;
  isPathIgnored(path: string): Promise<boolean>;
};
type LinterConstructor = new (options: Row) => Linter;
function row(value: unknown): Row {
  assert.ok(value !== null && typeof value === "object" && !Array.isArray(value));
  return value as Row;
}
assert.equal(process.argv.length, 3);
assert.equal(process.env["GITHUB_REPOSITORY"], "agent-teams-ai/agent-teams-token");
assert.equal(process.env["GITHUB_REPOSITORY_ID"], "1348461381");
assert.equal(process.env["GITHUB_REF"], "refs/heads/diagnostic/token-minimatch-host-lock-20261129");
assert.ok(["24.21.0", "26.11.1"].includes(process.versions.node));
const suppliedRoot = process.argv[2], workspace = process.env["GITHUB_WORKSPACE"];
assert.ok(suppliedRoot !== undefined && workspace !== undefined);
const root = await realpath(suppliedRoot);
assert.ok([await realpath(join(workspace, "consumer")), await realpath(join(workspace, "consumer24"))].includes(root));
const stackManifestPath = await realpath(join(root, "node_modules", "stack-toolchain", "package.json"));
const stackManifest = row(JSON.parse(await readFile(stackManifestPath, "utf8")) as unknown);
assert.equal(stackManifest["name"], "stack-toolchain"); assert.equal(stackManifest["version"], "0.4.0");
const require = createRequire(stackManifestPath);
const eslintManifestPath = await realpath(require.resolve("eslint/package.json"));
const eslintManifest = row(JSON.parse(await readFile(eslintManifestPath, "utf8")) as unknown);
assert.equal(eslintManifest["name"], "eslint"); assert.equal(eslintManifest["version"], "10.3.0");
const eslintRequire = createRequire(eslintManifestPath);
const matcherManifest = row(JSON.parse(await readFile(eslintRequire.resolve("minimatch/package.json"), "utf8")) as unknown);
assert.equal(matcherManifest["name"], "minimatch"); assert.equal(matcherManifest["version"], "11.0.9");
const MatcherClass = row(eslintRequire("minimatch") as unknown)["Minimatch"];
assert.equal(typeof MatcherClass, "function");
const cases = [
  { pattern: "**/*.js", path: "src/file.js", partial: false, expected: true },
  { pattern: "**/*.js", path: "src/file.ts", partial: false, expected: false },
  { pattern: "**/*.js", path: ".hidden/file.js", partial: false, expected: true },
  { pattern: "src/**/*.js", path: "src", partial: true, expected: true },
  { pattern: "src/**/*.js", path: "tests", partial: true, expected: false },
  { pattern: "src/!(*.test).js", path: "src/main.js", partial: false, expected: true },
  { pattern: "src/!(*.test).js", path: "src/main.test.js", partial: false, expected: false },
  { pattern: "src/{a,b}.js", path: "src/a.js", partial: false, expected: true },
  { pattern: "src/{a,b}.js", path: "src/c.js", partial: false, expected: false },
];
for (const item of cases) {
  const matcher = new (MatcherClass as MatcherConstructor)(item.pattern, { dot: true });
  assert.equal(matcher.pattern, item.pattern);
  assert.equal(matcher.match(item.path, item.partial), item.expected, JSON.stringify(item));
}
const EslintClass = row(require("eslint") as unknown)["ESLint"];
assert.equal(typeof EslintClass, "function");
const linter = new (EslintClass as LinterConstructor)({
  cwd: root, overrideConfigFile: true,
  overrideConfig: [{ ignores: ["**/ignored.js"] }, { files: ["**/*.js"], rules: { "no-undef": "error" } }],
});
const broken = await linter.lintText("missingName();\n", { filePath: "included.js" });
assert.equal(broken.length, 1); assert.equal(broken[0]!.errorCount, 1);
assert.equal(broken[0]!.warningCount, 0); assert.equal(broken[0]!.messages[0]!.ruleId, "no-undef");
const fixed = await linter.lintText("const definedName = 1; void definedName;\n", { filePath: "included.js" });
assert.equal(fixed.length, 1); assert.equal(fixed[0]!.errorCount, 0); assert.equal(fixed[0]!.warningCount, 0);
assert.equal(await linter.isPathIgnored(join(root, "ignored.js")), true);
assert.equal(await linter.isPathIgnored(join(root, "included.js")), false);
console.log("ESLINT_MINIMATCH_COMPATIBILITY_PASS " + JSON.stringify({
  node: process.version, root, eslint: "10.3.0", minimatch: "11.0.9", matcherCases: cases.length,
  realLintDefectDetected: true, correctedLintPassed: true, ignoreSelectionPassed: true,
}));
