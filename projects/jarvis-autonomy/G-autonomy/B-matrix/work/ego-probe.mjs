// B-matrix 浏览器能力探针（ego lite API v2.2.1）
const task = await taskSpace("b-matrix browser probe");
const page = task.page("p1");
await page.goto("https://example.com/");
const title = await page.evaluate(() => document.title);
const firstLine = await page.evaluate(() => document.body.innerText.split("\n").filter((s) => s.trim())[0] || "");
console.log("EGO_SPACE=" + task.spaceId);
console.log("EGO_TITLE=" + title);
console.log("EGO_FIRST_LINE=" + firstLine);
