const task = await taskSpace("OMB 18999 用户入口核验");
const page = task.page("p1");
await page.goto("http://127.0.0.1:18999/pair");
await new Promise(r => setTimeout(r, 2500));

// 探查输入框与按钮
const shape = await page.evaluate(() => {
  const inputs = [...document.querySelectorAll("input")].map((e, i) => ({
    i, type: e.type, name: e.name, placeholder: e.placeholder, id: e.id,
  }));
  const buttons = [...document.querySelectorAll("button")].map((e, i) => ({
    i, text: (e.innerText || "").trim().slice(0, 40), type: e.type,
  }));
  return { inputs, buttons };
});
console.log("SHAPE " + JSON.stringify(shape));

// 填码：优先 placeholder/name 含 码|code 的输入框
const filled = await page.evaluate(() => {
  const code = "6MNV-NCN9-FXCU";
  const inputs = [...document.querySelectorAll("input")];
  const target = inputs.find(e => /code|码/i.test((e.placeholder || "") + e.name + e.id)) || inputs[0];
  if (!target) return { ok: false, why: "no input" };
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  setter.call(target, code);
  target.dispatchEvent(new Event("input", { bubbles: true }));
  target.dispatchEvent(new Event("change", { bubbles: true }));
  return { ok: true, value: target.value };
});
console.log("FILLED " + JSON.stringify(filled));

await new Promise(r => setTimeout(r, 600));

const clicked = await page.evaluate(() => {
  const btns = [...document.querySelectorAll("button")];
  const b = btns.find(e => /连接|确定|继续|Connect|Pair/i.test(e.innerText || "")) || btns[0];
  if (!b) return { ok: false };
  b.click();
  return { ok: true, text: (b.innerText || "").trim() };
});
console.log("CLICKED " + JSON.stringify(clicked));

await new Promise(r => setTimeout(r, 5000));

const after = await page.evaluate(async () => {
  const st = {};
  for (const p of ["/api/bots", "/api/health"]) {
    try { const r = await fetch(p, { credentials: "include" }); st[p] = r.status; } catch (e) { st[p] = "ERR"; }
  }
  return { url: location.href, st, text: (document.body.innerText || "").slice(0, 400) };
});
const shot = "G:/Users/Administrator/Documents/deepseek-harness/default-workspace/真贾维斯/ego/omb-pair-done.png";
await page.screenshot({ path: shot });
console.log("AFTER " + JSON.stringify({ ...after, shot }, null, 2));
