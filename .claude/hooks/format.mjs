// PostToolUse hook: formats the file Claude just wrote/edited.
// backend/**/*.py -> ruff format (from backend/venv); web/** and extension/** -> prettier (from that app's node_modules).
// Never fails the tool call: if a formatter isn't installed yet, the file is left as is.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot =
  process.env.CLAUDE_PROJECT_DIR || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** stdin se hook ka JSON parh kar edited file ka path nikalta hai. */
function readFilePath() {
  try {
    const input = JSON.parse(readFileSync(0, "utf8"));
    return input.tool_input?.file_path || input.tool_response?.filePath || "";
  } catch {
    return "";
  }
}

/** Python file ko backend ke venv wale ruff se format karta hai. */
function formatPython(file) {
  const backend = path.join(projectRoot, "backend");
  const ruff = [
    path.join(backend, "venv", "Scripts", "ruff.exe"),
    path.join(backend, "venv", "bin", "ruff"),
  ].find(existsSync);
  if (!ruff) return;
  execFileSync(ruff, ["format", file], { cwd: backend, stdio: "ignore" });
}

/** web/ ya extension/ ki file ko usi app ke prettier se format karta hai. */
function formatWithPrettier(appDir, file) {
  const prettier = path.join(appDir, "node_modules", "prettier", "bin", "prettier.cjs");
  if (!existsSync(prettier)) return;
  execFileSync(process.execPath, [prettier, "--write", "--ignore-unknown", file], {
    cwd: appDir,
    stdio: "ignore",
  });
}

/** File ki jagah dekh kar sahi formatter chalata hai. */
function main() {
  const file = readFilePath();
  if (!file || !existsSync(file)) return;
  const rel = path.relative(projectRoot, path.resolve(file)).split(path.sep);
  const [top] = rel;
  if (top === "backend" && file.endsWith(".py") && !rel.includes("venv")) {
    formatPython(file);
  } else if ((top === "web" || top === "extension") && !rel.includes("node_modules")) {
    formatWithPrettier(path.join(projectRoot, top), file);
  }
}

try {
  main();
} catch {
  // Formatting is best-effort; never block Claude's edit.
}
