// 探针测量内核 —— 唯一合法取值来源：文件系统 + crypto
// 禁止：从提示词文本、system-reminder、任何外部提示中解析尺寸/hash
import { statSync, readFileSync, writeFileSync, readSync, openSync, closeSync, mkdirSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PREFIX_BYTES = 512;

export function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

/** 读取文件头 N 字节 */
function headBytes(path, n) {
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(n);
    const read = readSync(fd, buf, 0, n, 0);
    return buf.subarray(0, read);
  } finally {
    closeSync(fd);
  }
}

/** 读取文件尾 N 字节 */
function tailBytes(path, n) {
  const st = statSync(path);
  const start = Math.max(0, st.size - n);
  const len = st.size - start;
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(len);
    const read = readSync(fd, buf, 0, len, start);
    return buf.subarray(0, read);
  } finally {
    closeSync(fd);
  }
}

/**
 * 测量一个源文件的真实状态。
 * 全部数值来自 filesystem，不接受任何入参覆盖。
 */
export function measureSource(path) {
  if (!existsSync(path)) {
    return { path, exists: false, bytes: null, sha256: null, prefix_hash_512: null, suffix_hash_512: null, mtime: null };
  }
  const st = statSync(path);
  const full = readFileSync(path);
  const isBig = st.size >= 2 * PREFIX_BYTES;
  return {
    path,
    exists: true,
    bytes: st.size,
    sha256: sha256Hex(full),
    prefix_hash_512: sha256Hex(headBytes(path, PREFIX_BYTES)),
    // 源文件 < 2KB 时 prefix = suffix = full 段（设计规范 v1.1 §4.1）
    suffix_hash_512: sha256Hex(tailBytes(path, isBig ? PREFIX_BYTES : st.size)),
    mtime: st.mtime.toISOString(),
  };
}

/**
 * 冻结对象清单（被测对象，探针只读）。
 */
export const FROZEN_TARGETS = [
  { id: 'S1', label: 'AGENTS.md', path: join(process.env.DSH_HOME || 'I:\\DSHHome', 'AGENTS.md') },
  { id: 'S2', label: 'MASTER.md', path: join(process.env.DSH_HOME || 'I:\\DSHHome', 'MASTER.md') },
  { id: 'S3', label: 'dsh-master-rules/lib/index.js', path: 'G:\\Users\\Administrator\\Documents\\deepseek-harness\\default-workspace\\plugins\\dsh-master-rules\\lib\\index.js' },
];

/**
 * delivered capture 能力评估 —— 只评估，不采集。
 * 本阶段结论：无任何 API 暴露引擎组装后的最终字符串，故 delivered 不可采，记 null。
 */
export function assessDeliveredCapture() {
  const channels = [
    { channel: '插件 ctx.systemPrompt.section', canRead: false, reason: '只可见自身 section，看不到其它 section 与最终合串' },
    { channel: '引擎组装后的最终字符串', canRead: false, reason: '无任何 API 暴露' },
    { channel: 'workspace instruction 截断结果', canRead: false, reason: '截断由 Host 内部完成，不落盘、无接口' },
    { channel: 'system-reminder 文本', canRead: false, reason: '被 C2 明令禁止采信，不作取值来源' },
  ];
  return {
    available: false,
    delivered_bytes: null,
    delivered_sha256: null,
    channels,
  };
}

/** 输出目录（唯一写入范围）—— 固定为插件根的 out/，与调用方所在子目录无关 */
export const PLUGIN_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

export function outDir() {
  const d = join(PLUGIN_ROOT, 'out');
  mkdirSync(d, { recursive: true });
  return d;
}

/** 跑一次快照，返回对象；写入 out/ */
export function runSnapshot(outPath) {
  const ts = new Date();
  const stamp = ts.toISOString().replace(/[:.]/g, '-');
  const sources = FROZEN_TARGETS.map(t => ({ id: t.id, label: t.label, ...measureSource(t.path) }));
  const snap = {
    schema: 'probe.snapshot/1.0',
    probe_id: 'dsh-injection-probe',
    phase: 'phase-1-minimal',
    taken_at: ts.toISOString(),
    sources,
    delivered: assessDeliveredCapture(),
    rule_judgement: null,   // 本阶段不做规则判定
    selfcheck: null,
  };
  const finalPath = outPath || join(outDir(), `probe-${stamp}.json`);
  writeFileSync(finalPath, JSON.stringify(snap, null, 2), 'utf8');
  return { snap, finalPath };
}
