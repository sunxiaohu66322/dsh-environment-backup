// live-api.mjs —— 「实时工作台」数据聚合 v2
//
// v2 修正：原来只读 18195（我们给 DSH CLI 埋的点），
// 结果 OMB 明明在跑却被判成"停摆"。OMB 的活动在它自己的事件流里：
//   <数据目录>/events/<threadId>.ndjson
// 现在以它为主数据源，18195 作为补充（CLI 执行链）。

import fs from 'node:fs';
import path from 'node:path';

const OMB_DATA = process.env.OMB_DATA_DIR || 'D:\\DSH_Cache\\cache\\tmp\\omb-a-isolated';
const TAIL_BYTES = 400 * 1024;

/** 只读文件尾部，避免把 8MB 全读进来 */
function tailLines(file, bytes = TAIL_BYTES) {
  try {
    const st = fs.statSync(file);
    const start = Math.max(0, st.size - bytes);
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(Math.min(bytes, st.size));
    fs.readSync(fd, buf, 0, buf.length, start);
    fs.closeSync(fd);
    const text = buf.toString('utf8');
    const lines = text.split('\n');
    if (start > 0) lines.shift();      // 第一行可能被截断
    return { lines: lines.filter(Boolean), mtime: st.mtimeMs, size: st.size };
  } catch {
    return { lines: [], mtime: 0, size: 0 };
  }
}

const TOOL_TEXT = {
  cmd_run_process: '执行命令',
  files_read_text_file: '读取文件',
  files_write_text_file: '写入文件',
  files_list: '列目录',
  files_search: '搜索文件',
  web_search: '网上搜索',
  web_fetch: '抓取网页',
  memory_write: '写记忆',
  memory_read: '读记忆',
  bot_send_message: '给其他机器人发消息',
  bot_list: '查看机器人列表',
  task_create: '创建任务',
  task_update: '更新任务',
};

function toolName(t) {
  const s = String(t || '');
  if (TOOL_TEXT[s]) return TOOL_TEXT[s];
  // files_search_files / cmd_run_process / memory_write_note … 按前缀归类
  if (/^files?_(read|open)/.test(s)) return '读取文件';
  if (/^files?_(write|create|edit)/.test(s)) return '写入文件';
  if (/^files?_(search|find|glob)/.test(s)) return '搜索文件';
  if (/^files?_(list|ls)/.test(s)) return '列目录';
  if (/^cmd_|^shell_|^pwsh|^bash/.test(s)) return '执行命令';
  if (/^web_(search|query)/.test(s)) return '网上搜索';
  if (/^web_(fetch|get)/.test(s)) return '抓取网页';
  if (/^memory_/.test(s)) return '读写记忆';
  if (/^bot_/.test(s)) return '机器人协作';
  if (/^task_/.test(s)) return '任务操作';
  if (/^agents?_/.test(s)) return '机器人协作';
  if (/^browser_/.test(s)) return '操作浏览器';
  if (/^ego/.test(s)) return '操作浏览器';
  if (/^context_/.test(s)) return '整理上下文';
  return s.replace(/_/g, ' ') || '工具';
}

/** 把一条 OMB 事件翻译成人话；不需要展示的返回 null */
function translate(e, toolById, lastStarted) {
  const t = e.type;
  if (t === 'turn.started') return { kind: 'turn-start', text: '收到你的一条消息，开始处理' };
  if (t === 'turn.completed') return { kind: 'turn-end', text: '这一轮处理结束' };
  if (t === 'item.started' && e.itemType === 'tool') {
    return { kind: 'tool-start', text: `正在${toolName(e.title)}`, tool: e.title };
  }
  if (t === 'item.completed' && e.itemType === 'tool') {
    return { kind: 'tool-end', text: `${toolName(e.title)} 完成`, tool: e.title };
  }
  if (t === 'context.summarizing') {
    return {
      kind: e.active ? 'ctx-start' : 'ctx-end',
      text: e.active
        ? '对话太长，正在压缩上下文（早期细节会被折叠，重要结论需要落进任务）'
        : '上下文压缩完成',
    };
  }
  if (t === 'runtime.notice') return { kind: 'notice', text: String(e.message || '').slice(0, 160) };
  if (t === 'thread.token-usage.updated') {
    return { kind: 'usage', text: `上下文占用 ${Math.round((e.contextTokens || 0) / 1000)}k tokens` };
  }
  return null;
}

export function buildLive({ ombThreads = [], ourLogs = [] }) {
  const nowMs = Date.now();
  const items = [];
  const channels = [];

  // ── 1. OMB 自己的事件流（主数据源）──
  const evDir = path.join(OMB_DATA, 'events');
  let files = [];
  try {
    files = fs.readdirSync(evDir).filter(f => f.endsWith('.ndjson'));
  } catch { }

  for (const f of ombThreads.length ? ombThreads.map(t => t.threadId + '.ndjson').filter(x => files.includes(x)) : files) {
    const full = path.join(evDir, f);
    const { lines, mtime } = tailLines(full);
    const threadId = f.replace('.ndjson', '');
    const label = ombThreads.find(t => t.threadId === threadId)?.name || threadId.slice(0, 8);

    let lastAt = null, lastTool = null, lastStarted = null, inTurn = false, summarizing = false;
    const toolById = new Map();
    for (const line of lines) {
      let e; try { e = JSON.parse(line); } catch { continue; }
      if (e.type === 'item.started' && e.itemType === 'tool' && e.itemId) toolById.set(e.itemId, e.title);
      const tr = translate(e, toolById, lastStarted);
      if (tr && tr.kind === 'tool-end' && !tr.tool && lastStarted) { tr.tool = lastStarted; tr.text = toolName(lastStarted) + ' 完成'; }
      if (!tr) continue;
      const at = e.createdAt ? new Date(e.createdAt).toISOString() : null;
      if (at && (!lastAt || at > lastAt)) lastAt = at;
      if (tr.kind === 'turn-start') inTurn = true;
      if (tr.kind === 'turn-end') { inTurn = false; lastTool = null; }
      if (tr.kind === 'tool-start') { lastTool = tr.text; lastStarted = tr.tool; }
      if (tr.kind === 'ctx-start') summarizing = true;
      if (tr.kind === 'ctx-end') summarizing = false;
      // 只推"有意义"的：工具、轮次、上下文、提示；usage 太密不推
      if (tr.kind === 'usage') continue;
      items.push({
        at, service: 'omb', source: 'omb-event',
        bot: label, threadId,
        kind: tr.kind, level: /失败|失败|error/i.test(tr.text) ? 'error' : 'info',
        text: tr.text,
        tool: tr.tool || null,
      });
    }
    const idleMs = lastAt ? nowMs - Date.parse(lastAt) : null;
    channels.push({
      id: 'omb:' + threadId, label, kind: 'omb',
      lastAt, idleMinutes: idleMs == null ? null : Math.round(idleMs / 60000),
      nowDoing: inTurn ? (lastTool || '思考中') : '空闲',
      summarizing,
      state: idleMs == null ? 'unknown' : (inTurn ? 'live' : 'idle'),
    });
  }

  // ── 2. 我们自己的执行链（18195 补充）──
  for (const r of ourLogs || []) {
    const op = String(r.operation || '');
    let text = null;
    if (op === 'worker.run.start') text = '执行工人：开始干活';
    else if (op === 'worker.run.end') text = '执行工人：干完了';
    else if (op === 'artifact.register' || op === 'artifact.registered') text = '登记交付文件';
    else if (op === 'run.settle' || op === 'run.settled') text = '结算任务结果';
    else if (op === 'task.created') text = '拆出一个新任务';
    else if (op.startsWith('tool.call')) text = '执行命令';
    if (!text) continue;
    items.push({
      at: r.ts ? new Date(r.ts).toISOString() : null,
      service: r.service || 'cli', source: 'our-log',
      bot: null, threadId: null,
      kind: op, level: r.level === 'error' ? 'error' : 'info',
      text: `${text}${r.detail && r.detail.name ? '：' + r.detail.name : ''}`,
      tool: null,
    });
  }

  items.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
  const newest = items[0]?.at || null;
  const newestMs = newest ? Date.parse(newest) : NaN;
  const idleMinutes = Number.isNaN(newestMs) ? null : Math.round((nowMs - newestMs) / 60000);

  return {
    ok: true,
    at: new Date(nowMs).toISOString(),
    items: items.slice(0, 120),
    channels: channels.sort((a, b) => (a.idleMinutes ?? 1e9) - (b.idleMinutes ?? 1e9)),
    newestAt: newest,
    idleMinutes,
    source: { omb: OMB_DATA, threads: files.length },
  };
}







