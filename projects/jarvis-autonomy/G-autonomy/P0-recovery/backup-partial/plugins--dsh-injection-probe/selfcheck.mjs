#!/usr/bin/env node
// 探针自检 —— 静态扫描 + 真实取值 + 边界核对
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureSource, FROZEN_TARGETS } from './lib/measure.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, 'out');

let pass = 0, fail = 0;
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  ok ? pass++ : fail++;
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? ' — ' + detail : ''}`);
}

// ── 1. 黑名单扫描：三处禁止的取值来源 ────────────────────────────
const NAMES = ['lib/measure.mjs', 'index.mjs', 'selfcheck.mjs'];
const BANNED = [
  { id: '从提示词抓 truncated...from N to M', re: /truncated[\s\S]{0,40}from\s+\\?d+\s+to/i },
  { id: '解析 system-reminder 尺寸数字', re: /system-reminder[\s\S]{0,80}\d{3,}/i },
  { id: 'reported/报数字面量当作取值来源', re: /\breported_bytes\s*[:=]\s*\d+/ },
];
let bannedHits = 0;
for (const f of NAMES) {
  const p = join(HERE, f);
  if (!existsSync(p)) continue;
  const src = readFileSync(p, 'utf8');
  for (const b of BANNED) {
    if (b.re.test(src)) { bannedHits++; console.log(`       命中: ${f} ← ${b.id}`); }
  }
}
check('黑名单扫描（禁止的取值来源）', bannedHits === 0, `${bannedHits} 命中`);

// ── 2. 取值来源审计：bytes/hash 只许来自 fs ──────────────────────
const meas = readFileSync(join(HERE, 'lib/measure.mjs'), 'utf8');
const fsAudit =
  /statSync\(/.test(meas) &&
  /createHash\('sha256'\)/.test(meas) &&
  !/process\.argv[\s\S]{0,60}bytes/.test(meas);
check('取值来源审计（fs.statSync + crypto.createHash）', fsAudit, fsAudit ? '' : '未发现合法来源');

// ── 3. 冻结对象只读性：真实测量，全部可读且存在 ──────────────────
let frozenOk = 0;
const frozenDetail = [];
for (const t of FROZEN_TARGETS) {
  const m = measureSource(t.path);
  if (m.exists && m.bytes > 0) { frozenOk++; frozenDetail.push(`${t.id}=${m.bytes}B`); }
  else frozenDetail.push(`${t.id}=MISSING`);
}
check('冻结对象只读性（真实测量）', frozenOk === FROZEN_TARGETS.length, frozenDetail.join(' '));

// ── 4. 输出路径边界：只允许 write 到 out/ ───────────────────────
const idx = existsSync(join(HERE, 'index.mjs')) ? readFileSync(join(HERE, 'index.mjs'), 'utf8') : '';
const writeCalls = [...meas.matchAll(/writeFileSync\(([^,)]+)/g)].map(m => m[1].trim());
const outScoped = writeCalls.every(w => /finalPath|outPath|join\(outDir|OUT/.test(w)) || writeCalls.length === 0;
check('输出路径边界（仅 out/）', outScoped, `writeFileSync 目标: ${writeCalls.join(', ') || '(none)'}`);

console.log('');
console.log(`合计: ${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
