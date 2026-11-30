// 从 OMB 真 UI 派发 ACP 执行任务
const CODE = "LTQB-7MRG-N57P";
const BOT = "omb-acp-exec";
const WD = "D:\\DSH_Cache\\cache\\tmp\\team-workspace-v2\\omb-acp-work";

const task = await taskSpace("OMB 18999 用户入口核验");
const page = task.page("p1");

// 1) 确认登录态
await page.goto("http://127.0.0.1:18999/");
await new Promise(r => setTimeout(r, 2500));
let st = await page.evaluate(async () => (await fetch("/api/bots", { credentials: "include" })).status);
console.log("AUTH_BEFORE " + st);

// 2) 若掉线则重新配对
if (st !== 200) {
  await page.goto("http://127.0.0.1:18999/pair");
  await new Promise(r => setTimeout(r, 2000));
  await page.evaluate((code) => {
    const input = document.querySelector("#pair-code") || document.querySelector("input");
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    setter.call(input, code);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    const btn = [...document.querySelectorAll("button")].find(b => /连接/.test(b.innerText)) || document.querySelector("button");
    btn.click();
  }, CODE);
  await new Promise(r => setTimeout(r, 5000));
  st = await page.evaluate(async () => (await fetch("/api/bots", { credentials: "include" })).status);
  console.log("AUTH_AFTER_PAIR " + st);
}

// 3) 打开目标 bot
await page.goto("http://127.0.0.1:18999/");
await new Promise(r => setTimeout(r, 3000));
const opened = await page.evaluate((name) => {
  const el = [...document.querySelectorAll("*")].find(e =>
    e.children.length === 0 && (e.innerText || "").trim() === name);
  if (!el) return { ok: false };
  el.click();
  return { ok: true };
}, BOT);
console.log("OPEN " + JSON.stringify(opened));
await new Promise(r => setTimeout(r, 2500));

// 4) 输入任务并发送
const msg = `在工作目录 ${WD} 下创建文件 acp-proof.txt，内容写一行 OMB-ACP-EXECUTION-OK。写完后用文件读取工具读回该文件，然后报告文件的真实完整路径和读到的内容。`;
const typed = await page.evaluate((m) => {
  const t = document.querySelector("textarea");
  if (!t) return { ok: false };
  Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set.call(t, m);
  t.dispatchEvent(new Event("input", { bubbles: true }));
  return { ok: true };
}, msg);
console.log("TYPED " + JSON.stringify(typed));

await new Promise(r => setTimeout(r, 700));
const sent = await page.evaluate(() => {
  const b = [...document.querySelectorAll("button")].find(e =>
    /发送消息|send/i.test((e.getAttribute("aria-label") || "") + (e.innerText || "") + (e.title || "")));
  if (!b) return { ok: false };
  b.click();
  return { ok: true, text: (b.innerText || "").trim() };
});
console.log("SENT " + JSON.stringify(sent));

const shot = "G:/Users/Administrator/Documents/deepseek-harness/default-workspace/真贾维斯/ego/omb-acp-task-sent.png";
await page.screenshot({ path: shot });
console.log("SHOT " + shot);
