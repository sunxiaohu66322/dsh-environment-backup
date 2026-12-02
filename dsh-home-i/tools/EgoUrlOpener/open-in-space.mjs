// 在固定的 ego 任务空间里打开一个外部链接（供 URL 转发器调用）
// URL 从同目录的 url.txt 读取（脚本不继承 shell 环境变量）
const fs = await import("node:fs/promises");
const raw = (await fs.readFile("I:/DSHHome/tools/EgoUrlOpener/url.txt", "utf8")).trim();
if (!raw) {
  console.log("EGO_OPEN_RESULT={\"ok\":false,\"err\":\"empty url\"}");
} else {
  const task = await taskSpace("外部链接");
  const page = await task.newPage();
  await page.goto(raw, { timeout: 30000, waitUntil: "commit" });
  const title = await page.title();
  const url = await page.url();
  console.log(
    "EGO_OPEN_RESULT=" +
      JSON.stringify({ ok: true, spaceId: task.spaceId, label: page.label, title, url }),
  );
}
