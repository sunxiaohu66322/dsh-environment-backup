import fs from 'fs';
import path from 'path';

const root = 'G:\\Users\\Administrator\\Documents\\deepseek-harness';
const hits = [];
const re = /小浣熊|raccoon|start_dashboard/i;

function walk(dir, depth) {
  if (depth > 6) return;
  let items;
  try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const it of items) {
    const p = path.join(dir, it.name);
    if (it.isDirectory()) {
      if (re.test(it.name)) hits.push('DIR  ' + p);
      walk(p, depth + 1);
    } else if (/\.vbs$/i.test(it.name) || re.test(it.name)) {
      if (re.test(it.name) || /start_dashboard/i.test(it.name)) hits.push('FILE ' + p);
    }
  }
}

walk(root, 0);

const out = 'D:\\DSH_Cache\\cache\\tmp\\omb-a-isolated\\workspaces\\0e8c3de9-7028-4d95-994a-c233041ea53c\\vbs_hits.json';
fs.writeFileSync(out, JSON.stringify(hits, null, 2), 'utf8');
