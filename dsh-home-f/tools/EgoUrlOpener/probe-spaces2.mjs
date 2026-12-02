const spaces = await listTaskSpaces();
const rows = spaces.map((s) => ({
  id: s.id, name: s.name, ownership: s.ownership,
  pages: s.pageCount ?? s.pages ?? null,
  active: s.active ?? null,
}));
console.log(JSON.stringify(rows, null, 2));
