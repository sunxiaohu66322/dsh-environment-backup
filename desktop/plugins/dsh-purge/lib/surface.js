import path from "node:path";
import fs from "node:fs";

/** 当前已接线的宿主面。gui / tui 先能识别，适配仍回退 web。 */
export const SURFACES = Object.freeze(["web", "desktop", "gui", "tui"]);

function norm(value) {
  return String(value || "").trim().toLowerCase();
}

function slash(value) {
  return String(value || "").replace(/\\/g, "/").toLowerCase();
}

function exeName(execPath) {
  return path.basename(String(execPath || "")).toLowerCase();
}

export function pathLooksDesktop(p) {
  const n = slash(p);
  if (!n) return false;
  // 安装目录可能叫 "DeepSeek Harness" / "deepseek-harness" / "DeepseekHarnessDesktop"。
  // 源码仓库也常带 deepseek-harness 名字，所以还要带 resources/、exe、.app/ 才算桌面安装。
  const harnessDir =
    n.includes("/deepseek harness/") ||
    n.includes("/deepseek-harness/") ||
    n.includes("/deepseekharness") ||
    /\/deepseek[\s._-]*harness/.test(n);
  return (
    n.includes("/dsh desktop/") ||
    n.includes("/dsh desktop.app/") ||
    // "dsh-desktop" 是安装目录名片段；但 "@deepseek-ai/dsh-desktop-host" 是宿主运行时「包名」
    // （源码版进程入口就是它），路径里也含 "dsh-desktop"，那不是安装目录 ——
    // 名字兜底必须排除这个 npm 命名空间，否则源码桌面宿主会被误当打包安装。
    (n.includes("dsh-desktop") && !/@deepseek-ai\/dsh-desktop/.test(n)) ||
    n.includes("dsh-plugin-desktop") ||
    n.includes("/deepseek harness.app/") ||
    (harnessDir && (n.includes("/resources/") || n.includes("/contents/resources/") || n.endsWith("/resources"))) ||
    /\/dsh desktop\.exe$/i.test(n) ||
    /\/deepseek[\s._-]*harness\.exe$/i.test(n) ||
    n.endsWith("/host-process-entry.js") ||
    n.endsWith("/desktop-cli.js")
  );
}

function resourcesLookLikeDesktopInstall(resourcesPath) {
  if (!resourcesPath) return false;
  const n = slash(resourcesPath);
  if (!(n.endsWith("/resources") || n.includes("/contents/resources"))) return false;
  // 只认「打包实体标记」：app.asar 文件 / app/dsh / app.asar.unpacked/dsh。
  // 不再用「目录名像 deepseek-harness + 以 /resources 结尾」这种名字+后缀单证 ——
  // 源码构建的 Electron 其 process.resourcesPath 落在
  // node_modules/.pnpm/electron@…/dist/resources，会被那种规则误判成打包安装。
  try {
    const asar = path.join(resourcesPath, "app.asar");
    if (fs.existsSync(asar) && fs.statSync(asar).isFile()) return true;
    if (fs.existsSync(path.join(resourcesPath, "app", "dsh"))) return true;
    if (fs.existsSync(path.join(resourcesPath, "app.asar.unpacked", "dsh"))) return true;
  } catch {
    /* ignore */
  }
  return false;
}

// 源码构建的桌面宿主：Electron 以 ELECTRON_RUN_AS_NODE 方式运行桌面宿主入口
// (@deepseek-ai/dsh-desktop-host/lib/index.js，或 desktop-cli.js / host-process-entry.js)。
// 这种布局既没有 resources/app 也没有 app.asar，resourcesPath 也不在安装目录下，
// 但进程参数能「结构化」证明这是桌面宿主 —— 身份是 desktop，与「是否打包」无关。
const SOURCE_DESKTOP_ENTRY_RE = /@deepseek-ai[\\/]dsh-desktop-host[\\/]|(?:desktop-cli|host-process-entry)\.js$/i;

function argvLooksLikeSourceDesktopHost(argv, execPath, env) {
  const isElectron = /^(electron|electron\.exe)$/i.test(path.basename(String(execPath || "")));
  if (!(env.ELECTRON_RUN_AS_NODE === "1" || isElectron)) return false;
  const list = Array.isArray(argv) ? argv : [];
  return list.some((a) => typeof a === "string" && a && SOURCE_DESKTOP_ENTRY_RE.test(a.replace(/\\/g, "/")));
}

export function isDesktopSurface(input = {}) {
  const env = input.env ?? process.env;
  const forced = norm(env.DSH_SURFACE);
  if (forced === "desktop") return true;
  if (forced && SURFACES.includes(forced)) return false;

  const execPath = input.execPath ?? process.execPath;
  const name = exeName(execPath);
  if (
    name === "dsh desktop.exe" ||
    name === "dsh desktop" ||
    name === "deepseek harness.exe" ||
    name === "deepseek-harness.exe" ||
    name === "deepseek harness" ||
    name === "deepseek-harness" ||
    /^deepseek[\s._-]*harness(\.exe)?$/.test(name)
  ) return true;
  if (pathLooksDesktop(execPath)) return true;

  const resourcesPath = input.resourcesPath ?? process.resourcesPath;
  if (resourcesLookLikeDesktopInstall(resourcesPath)) return true;

  const argv = input.argv ?? process.argv;
  if (argvLooksLikeSourceDesktopHost(argv, execPath, env)) return true;
  if ((Array.isArray(argv) ? argv : []).some((arg) => pathLooksDesktop(arg))) return true;

  const parentPort = input.parentPort !== undefined ? input.parentPort : process.parentPort;
  if (parentPort && (pathLooksDesktop(execPath) || resourcesLookLikeDesktopInstall(resourcesPath))) return true;

  if (env.ELECTRON_RUN_AS_NODE && (pathLooksDesktop(execPath) || resourcesLookLikeDesktopInstall(resourcesPath))) return true;
  return false;
}

function forcedSurface(env) {
  const forced = norm(env.DSH_SURFACE);
  return SURFACES.includes(forced) ? forced : "";
}

export function detectSurface(input = {}) {
  const env = input.env ?? process.env;
  const forced = forcedSurface(env);
  if (forced) return forced;
  if (isDesktopSurface(input)) return "desktop";
  return "web";
}

/** gui / tui 尚未单独适配，先走 web 重启与探测。 */
export function adapterFor(kind) {
  return kind === "desktop" ? "desktop" : "web";
}
