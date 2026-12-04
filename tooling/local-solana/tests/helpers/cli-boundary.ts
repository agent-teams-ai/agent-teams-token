import { executeFixture, runCliBoundary } from "../../src/composition/index.ts";
import { startupFailureCode } from "../../src/adapters/startup-custody.ts";
import { LocalSolanaError } from "../../src/domain/model.ts";

const mode = process.argv[2];
if (mode === "real-fixture") {
  try {
    await runCliBoundary(process.argv.slice(3), async (args) => {
      try { return await executeFixture(args); }
      catch (cause) {
        try { await sendPrivateFailure(cause); } catch {}
        throw cause;
      }
    });
  } finally {
    try { if (process.connected) { process.disconnect(); } } catch {}
  }
} else if (mode === "success" || mode === "output-failure") {
  await runCliBoundary([], async () => ({
    jsonPath: "/private/sensitive/output/evidence-opaque-123/evidence-report.v1.json",
    markdownPath: "/private/sensitive/output/evidence-opaque-123/evidence-report.v1.md",
  }), mode === "output-failure" ? {
    stdout: () => { throw new Error("raw output failure /private/key.json http://127.0.0.1:8899/"); },
    stderr: (value) => process.stderr.write(value),
    exitCode: (value) => { process.exitCode = value; },
  } : undefined);
} else {
  await runCliBoundary([], async () => {
    throw new Error("raw post-mutation cause /private/run/payer.json http://127.0.0.1:8899/ secret RPC body");
  });
}

async function sendPrivateFailure(cause: unknown): Promise<void> {
  const codes: string[] = [];
  const collect = (value: unknown, depth: number): void => {
    if (codes.length >= 8) { return; }
    if (value instanceof AggregateError && depth < 3 && value.errors.length > 0) {
      for (const error of value.errors.slice(0, 8)) { collect(error, depth + 1); }
    } else {
      let code: unknown;
      try {
        code = value instanceof LocalSolanaError
          ? Object.getOwnPropertyDescriptor(value, "code")?.value : startupFailureCode(value);
      } catch { code = "UNKNOWN"; }
      // Match the existing private failure-evidence diagnosticCode contract.
      codes.push(typeof code === "string" && /^[A-Z][A-Z0-9_]{2,95}$/u.test(code) ? code : "UNKNOWN");
    }
  };
  collect(cause, 0);
  const send = process.send;
  if (send === undefined || !process.connected) { return; }
  await new Promise<void>((resolve) => {
    try {
      send.call(process, { type: "fixture-private-failure", phase: "unreported", codes }, () => { resolve(); });
    } catch { resolve(); }
  });
}
