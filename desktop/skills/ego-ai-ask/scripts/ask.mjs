// ego-ask v2 · 在 ego 的 AI 空间里问一句、拿答复原文、落盘 JSON
//
// v2 相对 v1 的三处硬修（2026-11-28 实测）：
//   1) 入口改回根域名 https://newshare.jlkjy.cn/ —— /auth/login?carid=X 现在要 User Token，
//      根域名有登录态就直接进 ChatGPT 界面。
//   2) 不再钉死车队 carid（旧默认 frz3olsg 已不在 68 辆车的列表里，钉死必超时）。
//   3) AI 空间是独立 cookie 罐（实测 0 条 cookie），所以每次先自动从主浏览器
//      （CDP 9224）导出 jlkjy 域 cookie，再用 Network.setCookies 灌进本空间。
//      cookie 值只走临时文件，不进命令行。
//
// 退出码：0 成功 / 2 参数错 / 3 连不上 ego / 4 入口打不开 / 5 未登录或无输入框 / 6 答复超时 / 7 内部异常
import { spawn } from "node:child_process";
import { writeFile, mkdir, unlink } from "node:fs/promises";
import { existsSync, readdirSync } from "node:fs";
import { dirname } from "node:path";
import { tmpdir } from "node:os";

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const flag = (name) => process.argv.includes(`--${name}`);

const prompt = arg("prompt");
const out = arg("out");
const settleMs = Number(arg("settle-ms", "4000"));
const maxWaitMs = Number(arg("max-wait-ms", "180000"));
const entryUrl = arg("entry", "https://newshare.jlkjy.cn/");
const noCookie = flag("no-cookie");
const cdpPort = arg("cdp-port", process.env.EGO_CDP_PORT || "9224");

if (!prompt) { process.stderr.write("missing --prompt\n"); process.exit(2); }
if (!out) { process.stderr.write("missing --out\n"); process.exit(2); }

// ---- ego 可执行文件：按版本号取最新，不写死 0.6.3.17 ----
function findEgoCli() {
  const fixed = "C:\\Program Files\\Citro Labs\\ego lite\\Application";
  try {
    const vers = readdirSync(fixed, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort((a, b) => (a > b ? -1 : 1));
    for (const v of vers) {
      const p = `${fixed}\\${v}\\ego-browser.exe`;
      if (existsSync(p)) return p;
    }
  } catch {}
  return "ego-browser.exe";
}

// ---- 从主浏览器 CDP 导出 jlkjy cookie（值只写临时文件）----
async function exportCookies() {
  const verRes = await fetch(`http://127.0.0.1:${cdpPort}/json/version`).then((r) => r.json());
  const wsUrl = verRes.webSocketDebuggerUrl;
  const cookies = await new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => { try { ws.close(); } catch {} reject(new Error("cdp timeout")); }, 15000);
    ws.addEventListener("open", () => ws.send(JSON.stringify({ id: 1, method: "Storage.getCookies", params: {} })));
    ws.addEventListener("message", (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.id !== 1) return;
      clearTimeout(timer);
      try { ws.close(); } catch {}
      if (m.error) return reject(new Error(JSON.stringify(m.error)));
      const all = (m.result && m.result.cookies) || [];
      resolve(all.filter((c) => String(c.domain).includes("jlkjy.cn")));
    });
    ws.addEventListener("error", (e) => { clearTimeout(timer); reject(new Error("ws error " + String(e && e.message))); });
  });
  return cookies;
}

const ascii = (s) =>
  String(s).replace(/[\u007f-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));

await mkdir(dirname(out), { recursive: true }).catch(() => {});

let ckPath = "";
let ckCount = 0;
if (!noCookie) {
  try {
    const ck = await exportCookies();
    ckCount = ck.length;
    ckPath = `${tmpdir()}\\ego-ask-ck-${process.pid}.json`;
    await writeFile(ckPath, JSON.stringify(ck), "utf8");
  } catch (e) {
    await writeFile(out, JSON.stringify({ ok: false, stage: "cookie-bootstrap", reason: "从主浏览器取 cookie 失败：" + String(e) }, null, 2), "utf8");
    process.exit(3);
  }
}

const browserScript = `
(async () => {
const ENTRY = ${JSON.stringify(entryUrl)};
const PROMPT = ${JSON.stringify(prompt)};
const SETTLE = ${settleMs};
const MAXWAIT = ${maxWaitMs};
const CKPATH = ${JSON.stringify(ckPath)};
const BUSY = "当前会话所属车繁忙";
const SAY = "ChatGPT 说";
const YOU = "你说";
const log = [];
const step = (m) => log.push(m);

let task;
try { task = await taskSpace("ego-ask " + PROMPT.slice(0, 20)); }
catch (e) { console.log(JSON.stringify({ stage: "space", error: String(e) })); throw e; }

const base = { spaceId: task.spaceId, spaceName: task.name, ownership: task.ownership };

try {
  const pages = await task.pages();
  const page = pages[0];

  if (CKPATH) {
    try {
      const fs = await import("node:fs");
      const ck = JSON.parse(fs.readFileSync(CKPATH, "utf8"));
      const list = ck.map((c) => {
        const o = { name: c.name, value: c.value, domain: c.domain, path: c.path || "/", secure: !!c.secure, httpOnly: !!c.httpOnly };
        if (typeof c.expires === "number" && c.expires > 0) o.expires = c.expires;
        if (c.sameSite) o.sameSite = c.sameSite;
        return o;
      });
      await cdp("Network.setCookies", { cookies: list });
      step("cookies:set" + list.length);
    } catch (e) { step("cookie-fail:" + String(e).slice(0, 120)); }
  }

  let opened = false, gotoErr = null;
  for (let a = 1; a <= 3 && !opened; a++) {
    try { await page.goto(ENTRY, { waitUntil: "commit", timeout: 90000 }); opened = true; step("entry:attempt" + a); }
    catch (e) { gotoErr = String(e).slice(0, 160); step("goto-retry" + a); await page.waitForTimeout(3000); }
  }
  if (!opened) { console.log(JSON.stringify({ ...base, stage: "no-entry", gotoErr, steps: log })); process.exit(4); }

  let ready = false;
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(2000);
    ready = await page.evaluate(() => !!document.querySelector(".ProseMirror"));
    if (ready) { step("editor:" + (i + 1) * 2 + "s"); break; }
  }
  if (!ready) {
    const u = await page.url();
    const body = await page.evaluate(() => (document.body ? document.body.innerText.slice(0, 600) : ""));
    const isLogin = await page.evaluate(() => !!document.querySelector("#tokenInput"));
    console.log(JSON.stringify({ ...base, stage: isLogin ? "auth-needed" : "no-editor", urlAfter: u, bodyText: body, steps: log }));
    process.exit(5);
  }

  const baseLen = await page.evaluate(() => (document.body ? document.body.innerText.length : 0));
  await page.click(".ProseMirror");
  await page.keyboard.insertText(PROMPT);
  step("typed:" + PROMPT.length);
  await page.keyboard.press("Enter");
  step("sent");

  const t0 = Date.now();
  let last = "", stableSince = 0, finalText = "", busy = false, readErr = null;
  while (Date.now() - t0 < MAXWAIT) {
    await page.waitForTimeout(2000);
    let pr;
    try {
      pr = await page.evaluate(() => {
        const bt = document.body ? document.body.innerText : "";
        const busy = bt.indexOf("当前会话所属车繁忙") >= 0;
        const cands = [...document.querySelectorAll("div,section,article")].filter((el) => {
          const t = el.innerText || "";
          return t.indexOf("ChatGPT 说") >= 0 && t.indexOf("你说") >= 0 && t.length < 8000;
        });
        let ans = "";
        if (cands.length) {
          cands.sort((a, b) => (a.innerText || "").length - (b.innerText || "").length);
          const t = cands[0].innerText || "";
          const i = t.lastIndexOf("ChatGPT 说");
          ans = t.slice(i + "ChatGPT 说".length).replace(/^[\\s:：]+/, "").replace(/ChatGPT 可能会出错[\\s\\S]*$/, "").trim();
        }
        return { busy, ans, bodyLen: bt.length };
      });
    } catch (e) { readErr = String(e).slice(0, 160); continue; }
    if (pr.busy) { busy = true; step("busy"); break; }
    if (pr.bodyLen > baseLen + 20 && pr.ans) {
      if (pr.ans === last) {
        if (!stableSince) stableSince = Date.now();
        if (Date.now() - stableSince >= SETTLE) { finalText = pr.ans; break; }
      } else { last = pr.ans; stableSince = 0; }
    }
  }

  const elapsed = Date.now() - t0;
  const ok = Boolean(finalText) && !busy;
  console.log(JSON.stringify({
    ...base,
    stage: busy ? "busy" : ok ? "done" : "timeout",
    urlAfter: await page.url(),
    elapsed,
    answer: finalText.slice(0, 30000),
    steps: log,
    readErr,
  }));

  try { await task.finish({ keep: [] }); } catch {}
  process.exit(ok ? 0 : 6);
} catch (e) {
  try { await task.finish({ keep: [] }); } catch {}
  console.log(JSON.stringify({ ...base, stage: "error", error: String(e).slice(0, 500), steps: log }));
  process.exit(7);
}
})().catch((e) => { console.log(JSON.stringify({ stage: "fatal", error: String(e).slice(0, 500) })); process.exit(7); });
`;

const evalScript = ascii(browserScript);
const egoCli = findEgoCli();
const started = Date.now();

const child = spawn(egoCli, ["nodejs", "-e", evalScript], {
  windowsHide: true,
  shell: false,
  stdio: ["ignore", "pipe", "pipe"],
});
let stdout = "", stderr = "";
child.stdout.on("data", (d) => (stdout += d.toString("utf8")));
child.stderr.on("data", (d) => (stderr += d.toString("utf8")));
const killer = setTimeout(() => { try { child.kill(); } catch {} }, maxWaitMs + 90000);

child.on("error", async (e) => {
  clearTimeout(killer);
  const p = { ok: false, stage: "spawn", reason: "无法启动 ego-browser: " + String(e), ego_cli: egoCli };
  await writeFile(out, JSON.stringify(p, null, 2), "utf8");
  console.log(JSON.stringify(p, null, 2));
  process.exit(3);
});

child.on("close", async (code) => {
  clearTimeout(killer);
  if (ckPath) unlink(ckPath).catch(() => {});
  const scan = (t) => {
    const lines = String(t || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
      if (lines[i].startsWith("{")) { try { return JSON.parse(lines[i]); } catch {} }
    }
    return null;
  };
  const r = scan(stdout) || scan(stderr);
  const payload = {
    ok: Boolean(r && r.answer) && r.stage === "done",
    exit_code: code,
    prompt,
    answer: r ? r.answer || "" : "",
    stage: r ? r.stage || null : null,
    elapsed_ms: Date.now() - started,
    space_id: r ? r.spaceId ?? null : null,
    space_name: r ? r.spaceName ?? null : null,
    ownership: r ? r.ownership ?? null : null,
    url_after: r ? r.urlAfter ?? null : null,
    cookies_bootstrapped: ckCount,
    steps: r ? r.steps ?? null : null,
    body_text: r ? r.bodyText ?? null : null,
    ego_cli: egoCli,
    stderr_tail: stderr ? stderr.slice(-1200) : "",
  };
  if (!payload.ok) {
    payload.reason =
      code === 4 ? "入口打不开" :
      code === 5 ? "未登录或找不到输入框（cookie 掉了 / 车繁忙）" :
      code === 6 ? "答复超时（" + maxWaitMs + "ms）" :
      code === 3 ? "连不上 ego" : "ego-browser 返回非 0 或输出无法解析";
  }
  await writeFile(out, JSON.stringify(payload, null, 2), "utf8");
  process.stdout.write(JSON.stringify({ ok: payload.ok, stage: payload.stage, elapsed_ms: payload.elapsed_ms, answer: payload.answer.slice(0, 200), reason: payload.reason ?? null, out }) + "\n");
  process.exit(payload.ok ? 0 : (code || 7));
});
