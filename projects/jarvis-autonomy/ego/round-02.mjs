const task = await taskSpace("OMB 18999 用户入口核验");
const page = task.page("p1");
await page.goto("http://127.0.0.1:18999/");
await new Promise(r => setTimeout(r, 2500));

const probe = await page.evaluate(async () => {
  const out = { statuses: {}, storage: {}, cookie: document.cookie };
  for (const p of ["/api/bots", "/api/health", "/api/state", "/api/session"]) {
    try {
      const r = await fetch(p, { credentials: "include" });
      out.statuses[p] = r.status;
    } catch (e) { out.statuses[p] = "ERR:" + e.message; }
  }
  try { out.storage.local = Object.keys(localStorage); } catch {}
  try { out.storage.session = Object.keys(sessionStorage); } catch {}
  return out;
});

console.log(JSON.stringify(probe, null, 2));
