#!/usr/bin/env node
// 探针可执行入口 —— 采一次快照，落到 out/
// 用法: node index.mjs            → 采一次
//       node index.mjs --json     → 同时把快照打到 stdout
import { runSnapshot } from './lib/measure.mjs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const { snap, finalPath } = runSnapshot();

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(snap, null, 2));
} else {
  console.log(`snapshot written: ${finalPath}`);
  for (const s of snap.sources) {
    console.log(`  ${s.id} ${s.exists ? s.bytes + ' B  ' + s.sha256 : '(missing)'}  ${s.path}`);
  }
  console.log(`  delivered.available = ${snap.delivered.available}`);
}
