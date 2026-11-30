// 向 omb-ledger-exec 派发：验证 OMB 自己建 Task / Run / Artifact
const BOT = "omb-ledger-exec";
const task = await taskSpace("OMB 18999 用户入口核验");
const page = task.page("p1");

await page.goto("http://127.0.0.1:18999/");
await new Promise(r => setTimeout(r, 3000));
const auth = await page.evaluate(async () => (await fetch("/api/bots", { credentials: "include" })).status);
console.log("AUTH " + auth);

await page.evaluate((name) => {
  const el = [...document.querySelectorAll("*")].find(e => e.children.length === 0 && (e.innerText || "").trim() === name);
  if (el) el.click();
}, BOT);
await new Promise(r => setTimeout(r, 2500));

const msg = "请执行一次带账本的交付：在当前工作目录创建文件 ledger-proof.txt，内容写一行 OMB-LEDGER-OK。严格按你的账本协议先建任务、再干活、再登记产物与结算。做完报告 task_id、run_id、artifact_id、文件绝对路径、字节数、sha256 和文件内容。";
const typed = await page.evaluate((m) => {
  const t = document.querySelector("textarea");
  if (!t) return false;
  Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set.call(t, m);
  t.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
}, msg);
console.log("TYPED " + typed);

await new Promise(r => setTimeout(r, 600));
await page.evaluate(() => {
  const b = [...document.querySelectorAll("button")].find(e =>
    /发送消息|send/i.test((e.getAttribute("aria-label") || "") + (e.innerText || "") + (e.title || "")));
  if (b) b.click();
});
console.log("SENT");
await page.screenshot({ path: "G:/Users/Administrator/Documents/deepseek-harness/default-workspace/真贾维斯/ego/omb-ledger-sent.png" });
