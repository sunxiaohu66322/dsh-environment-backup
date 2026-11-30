// 打开 OMB 真 UI（18999），截图 + 抓可交互元素
const task = await taskSpace("OMB 18999 用户入口核验");
const page = task.page("p1");

await page.goto("http://127.0.0.1:18999/");
await page.waitForLoadState?.("networkidle").catch(() => {});
await new Promise(r => setTimeout(r, 3000));

const title = await page.evaluate(() => document.title);
const bodyText = await page.evaluate(() => (document.body.innerText || "").slice(0, 1200));
const counts = await page.evaluate(() => ({
  buttons: document.querySelectorAll("button").length,
  textareas: document.querySelectorAll("textarea").length,
  inputs: document.querySelectorAll("input").length,
  contentEditables: document.querySelectorAll('[contenteditable="true"]').length,
  rootChildren: document.getElementById("root")?.children.length ?? -1,
}));

const shot = "G:/Users/Administrator/Documents/deepseek-harness/default-workspace/真贾维斯/ego/omb-18999.png";
await page.screenshot({ path: shot });

console.log(JSON.stringify({ taskSpaceId: task.spaceId, page: page.label, url: page.url?.(), title, counts, shot, bodyText }, null, 2));
