// 一次性清理：关闭「外部链接」空间里由本方案开出的所有标签（保留空间本身）
const task = await taskSpace("外部链接");
const pages = await task.pages();
const closed = [];
for (const p of pages) {
  try {
    const name = p.label;
    await p.close();
    closed.push(name);
  } catch (e) {
    closed.push("FAIL:" + p.label);
  }
}
console.log("CLOSED=" + JSON.stringify({ spaceId: task.spaceId, closed }));
