// 诊断：列出 ego lite 里所有 TaskSpace（含 ownership / id / name / 页面数）
const spaces = await listTaskSpaces();
const rows = spaces.map((s) => ({
  id: s.id,
  spaceId: s.spaceId,
  name: s.name,
  ownership: s.ownership,
  status: s.status,
  pages: s.pages?.length ?? s.pageCount ?? null,
}));
console.log("TASKSPACES=" + JSON.stringify(rows, null, 2));
