// 第二轮：从真 UI 派发，要求写"当前工作目录"，验证 OMB 按 bot/thread 隔离 cwd
const CODE = "LTQB-7MRG-N57P";
const BOT = "omb-acp-exec";

const task = await taskSpace("OMB 18999 用户入口核验");
const page = task.page("p1");

await page.goto("http://127.0.0.1:18999/");
await new Promise(r => setTimeout(r, 2500));
let st = await page.evaluate(async () => (await fetch("/api/bots", { credentials: "include" })).status);
console.log("AUTH " + st);

if (st !== 200) {
  await page.goto("http://127.0.0.1:18999/pair");
  await new Promise(r => setTimeout(r, 2000));
  await page.evaluate((code) => {
    const i = document.querySelector("#pair-code") || document.querySelector("input");
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(i, code);
    i.dispatchEvent(new Event("input", { bubbles: true }));
    ([...document.querySelectorAll("button")].find(b => /连接/.test(b.innerText)) || document.querySelector("button")).click();
  }, CODE);
  await new Promise(r => setTimeout(r, 5000));
  console.log("PAIRED " + await page.evaluate(async () => (await fetch("/api/bots", { credentials: "include" })).status));
}

await page.goto("http://127.0.0.1:18999/");
await new Promise(r => setTimeout(r, 3000));
await page.evaluate((name) => {
  const el = [...document.querySelectorAll("*")].find(e => e.children.length === 0 && (e.innerText || "").trim() === name);
  if (el) el.click();
}, BOT);
await new Promise(r => setTimeout(r, 2500));

const msg = "请在当前工作目录下创建文件 acp-proof.txt，内容写一行 OMB-ACP-EXECUTION-OK。写完后用文件读取工具读回这个文件，然后报告：1) 文件的绝对完整路径；2) 读到的内容。";
const ok = await page.evaluate((m) => {
  const t = document.querySelector("textarea");
  if (!t) return false;
  Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set.call(t, m);
  t.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
}, msg);
console.log("TYPED " + ok);

await new Promise(r => setTimeout(r, 700));
await page.evaluate(() => {
  const b = [...document.querySelectorAll("button")].find(e =>
    /发送消息|send/i.test((e.getAttribute("aria-label") || "") + (e.innerText || "") + (e.title || "")));
  if (b) b.click();
});
console.log("SENT");
await page.screenshot({ path: "G:/Users/Administrator/Documents/deepseek-harness/default-workspace/真贾维斯/ego/omb-acp-task2.png" });
