// 并行验证：向两个 bot 各派一条任务，验证互不阻塞、目录与会话隔离
const BOT1 = "omb-acp-exec";
const BOT2 = "omb-acp-exec2";

const task = await taskSpace("OMB 18999 用户入口核验");
const page = task.page("p1");
await page.goto("http://127.0.0.1:18999/");
await new Promise(r => setTimeout(r, 3000));

async function sendTo(botName, msg) {
  await page.goto("http://127.0.0.1:18999/");
  await new Promise(r => setTimeout(r, 2500));
  const opened = await page.evaluate((name) => {
    const el = [...document.querySelectorAll("*")].find(e => e.children.length === 0 && (e.innerText || "").trim() === name);
    if (!el) return false;
    el.click();
    return true;
  }, botName);
  await new Promise(r => setTimeout(r, 2200));
  const typed = await page.evaluate((m) => {
    const t = document.querySelector("textarea");
    if (!t) return false;
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set.call(t, m);
    t.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  }, msg);
  await new Promise(r => setTimeout(r, 600));
  const clicked = await page.evaluate(() => {
    const b = [...document.querySelectorAll("button")].find(e =>
      /发送消息|send/i.test((e.getAttribute("aria-label") || "") + (e.innerText || "") + (e.title || "")));
    if (b) { b.click(); return true; }
    return false;
  });
  return { opened, typed, clicked };
}

// 先发给 bot2，再发给 bot1（第二条在第一条执行期间发出）
const r2 = await sendTo(BOT2, "请在当前工作目录下创建文件 parallel-2.txt，内容写 PARALLEL-BOT2-OK，写完后读回并报告绝对路径与内容。");
console.log("BOT2 " + JSON.stringify(r2));
await new Promise(r => setTimeout(r, 3000));
const r1 = await sendTo(BOT1, "请在当前工作目录下创建文件 parallel-1.txt，内容写 PARALLEL-BOT1-OK，写完后读回并报告绝对路径与内容。");
console.log("BOT1 " + JSON.stringify(r1));
