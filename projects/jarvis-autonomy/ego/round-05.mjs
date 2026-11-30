const task = await taskSpace("OMB 18999 用户入口核验");
const page = task.page("p1");
await page.goto("http://127.0.0.1:18999/");
await new Promise(r => setTimeout(r, 3000));

// 打开 w1-acp-bot 会话
const opened = await page.evaluate(() => {
  const el = [...document.querySelectorAll("*")].find(e =>
    e.children.length === 0 && (e.innerText || "").trim() === "w1-acp-bot");
  if (!el) return { ok: false };
  el.click();
  return { ok: true };
});
await new Promise(r => setTimeout(r, 2500));

// 找输入区（textarea / contenteditable / 带 placeholder 的 input）
const composer = await page.evaluate(() => {
  const t = document.querySelector("textarea");
  const ce = [...document.querySelectorAll('[contenteditable="true"]')].pop();
  const inp = [...document.querySelectorAll("input")].find(e => /message|消息|输入|command|Type/i.test(e.placeholder || ""));
  return {
    hasTextarea: !!t, hasCE: !!ce, hasInput: !!inp,
    which: t ? "textarea" : ce ? "contenteditable" : inp ? "input" : "none",
  };
});
console.log("COMPOSER " + JSON.stringify(composer));

const text = "[OMB-UI-TEST] 请在 D:/DSH_Cache/cache/tmp/team-workspace-v2/omb-a-isolated/task-workspaces 下建一个 omb-ui-proof.txt，内容写 OMB-UI-OK，然后读回来告诉我。";
const typed = await page.evaluate((msg) => {
  const t = document.querySelector("textarea");
  const ce = [...document.querySelectorAll('[contenteditable="true"]')].pop();
  const inp = [...document.querySelectorAll("input")].find(e => /message|消息|输入|command|Type/i.test(e.placeholder || ""));
  const target = t || ce || inp;
  if (!target) return { ok: false };
  if (t || inp) {
    const proto = t ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(target, msg);
    target.dispatchEvent(new Event("input", { bubbles: true }));
  } else {
    target.focus();
    target.innerText = msg;
    target.dispatchEvent(new InputEvent("input", { bubbles: true }));
  }
  return { ok: true, kind: t ? "textarea" : ce ? "ce" : "input" };
}, text);
console.log("TYPED " + JSON.stringify(typed));

await new Promise(r => setTimeout(r, 800));
const sent = await page.evaluate(() => {
  const btns = [...document.querySelectorAll("button")];
  const b = btns.find(e => /send|发送/i.test((e.getAttribute("aria-label") || "") + (e.title || "") + (e.innerText || "")));
  if (b) { b.click(); return { ok: true, via: "button", text: (b.innerText || b.getAttribute("aria-label") || "").trim() }; }
  return { ok: false };
});
if (!sent.ok) {
  await page.keyboard.press("Enter");
}
console.log("SENT " + JSON.stringify(sent));

await new Promise(r => setTimeout(r, 6000));
const after = await page.evaluate(async () => {
  const r = await fetch("/api/threads/fe368b5c-f354-405e-ad7d-30ed14e0eb9e/messages", { credentials: "include" });
  const j = await r.json().catch(() => null);
  const arr = j?.messages || [];
  const hit = arr.some(m => JSON.stringify(m).includes("OMB-UI-TEST"));
  return { status: r.status, total: arr.length, found: hit };
});
const shot = "G:/Users/Administrator/Documents/deepseek-harness/default-workspace/真贾维斯/ego/omb-task-sent.png";
await page.screenshot({ path: shot });
console.log("AFTER " + JSON.stringify({ ...after, shot }, null, 2));
