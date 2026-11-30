const task = await taskSpace("OMB 18999 用户入口核验");
const page = task.page("p1");

await page.goto("http://127.0.0.1:18999/pair#code=6MNV-NCN9-FXCU");
await new Promise(r => setTimeout(r, 4000));

const result = await page.evaluate(async () => {
  const out = { url: location.href, statuses: {}, text: (document.body.innerText || "").slice(0, 500) };
  for (const p of ["/api/bots", "/api/health"]) {
    try { const r = await fetch(p, { credentials: "include" }); out.statuses[p] = r.status; }
    catch (e) { out.statuses[p] = "ERR:" + e.message; }
  }
  return out;
});

const shot = "G:/Users/Administrator/Documents/deepseek-harness/default-workspace/真贾维斯/ego/omb-paired.png";
await page.screenshot({ path: shot });
console.log(JSON.stringify({ ...result, shot }, null, 2));
