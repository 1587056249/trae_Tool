import { spawnSync } from "node:child_process";
import { mkdirSync, copyFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";

function run(cmd, args, options = {}) {
  const r = spawnSync(cmd, args, { stdio: "inherit", ...options });
  if (r.status !== 0) {
    throw new Error(`${cmd} ${args.join(" ")} failed with code ${r.status}`);
  }
}

// desktop_tauri/ (cwd)
const desktopDir = process.cwd();
const backendRoot = resolve(desktopDir, ".."); // github_explainer/

const venvPython = resolve(backendRoot, ".venv", "Scripts", "python.exe");
if (!existsSync(venvPython)) {
  throw new Error(`未找到后端 venv：${venvPython}`);
}

// Build backend exe (PyInstaller)
run(venvPython, [
  "-m",
  "PyInstaller",
  "--noconfirm",
  "--clean",
  resolve(backendRoot, "desktop", "pyinstaller_backend.spec"),
], { cwd: backendRoot });

const builtExe = resolve(backendRoot, "dist", "github_explainer_backend.exe");
if (!existsSync(builtExe)) {
  throw new Error(`后端产物不存在：${builtExe}`);
}

// Copy into tauri resources for dev/build
const outDir = resolve(desktopDir, "src-tauri", "resources", "backend");
mkdirSync(outDir, { recursive: true });
copyFileSync(builtExe, join(outDir, "github_explainer_backend.exe"));

console.log("✅ backend.exe 已复制到：", outDir);

