// projects-api.mjs —— 以「项目」为核心的真实数据聚合（v2）
//
// v2 改变（按主人反馈）：
//   1. 每个项目给「人话摘要」，非技术人员能看懂这是什么项目
//   2. 按「投入权重」排序（任务/运行/产物/里程碑），不按时间
//   3. 进度不再受时间影响 —— 每行 100% 宽度按完成度填充
//
// 铁律：没有依据的一律 null + unknown，不编百分比。

const DONE = new Set(['已完成', '已验收', 'DONE', 'done']);
const RUNNING = new Set(['执行中', '进行中', 'RUNNING', 'running']);
const REVIEW = new Set(['待审核', 'REVIEW']);
const FAILED = new Set(['失败', '阻塞', 'FAILED', 'error']);

export function classify(statusRaw, statusText) {
  const s = String(statusText || statusRaw || '').trim();
  if (DONE.has(s)) return 'done';
  if (RUNNING.has(s)) return 'running';
  if (REVIEW.has(s)) return 'review';
  if (FAILED.has(s)) return 'failed';
  if (!s) return 'unknown';
  return 'todo';
}

const STALE_HOURS = 6;

/** 人话摘要：主人/领导能一眼看懂这个项目在干什么。
 *  key 优先按 project_id 精确匹配，其次按名字模式兜底。
 *  没有摘要的，返回 null（页面显示「账本未填写说明」，不编造）。*/
const SUMMARY_BY_ID = {
  'p-e6237726': '让 AI 团队自己跑活的全套流水线：接任务 → 分派 → 执行 → 出文件 → 记账 → 可追溯。这是整个贾维斯系统的地基。',
  'p-b0e5dcc0': '给所有项目做一个统一导航页：打开就能看到每个项目做到哪一步、资料在哪、谁在负责。',
  'p-b256cfa6': '做一个个人记账工具（MVP）：能记账、看月度报表。目前还在写需求和数据模型。',
  'p-9e11fb9d': '抖音店铺的整套运营方案：店铺诊断、货盘定价、短视频与直播排期、千川投放与达人合作。',
};

const SUMMARY_BY_PATTERN = [
  [/^\[B4-TEST\]/i, '早期接口联调测试，验证完就结束了，可忽略。'],
  [/^\[G-C-E2E\]/i, '端到端连通性测试，验证完就结束了，可忽略。'],
  [/^\[DBOARD/i, '看板界面的早期试验项目，已完成。'],
  [/上货台/, '抖店自动上货工具的调研与资料整理，还没正式开工。'],
  [/eplanner/i, '规划器的实验版本。'],
];

export function summarize(project) {
  if (SUMMARY_BY_ID[project.id]) return SUMMARY_BY_ID[project.id];
  const n = String(project.name || '');
  for (const [re, text] of SUMMARY_BY_PATTERN) if (re.test(n)) return text;
  if (project.id === '(未归属)') return '历史上散落的零散任务，还没归类到任何项目里。';
  return null;
}

/** 投入权重：不是时间，是「花了多少功夫」。用于排序。 */
export function deriveWeight(tasks) {
  let runs = 0, arts = 0, milestones = 0, doneCount = 0, recent = 0;
  const now = Date.now();
  for (const t of tasks) {
    runs += Number(t.run_count || 0);
    arts += Number(t.artifact_count || 0);
    const c = classify(t.status_raw, t.status);
    if (c === 'done') doneCount++;
    // 里程碑：标题里带 M1/M2/P0/P1 这类编号，通常是大工程
    if (/^\[?[MP]\d[｜|\-]|^M\d｜|^P\d[-－]/.test(String(t.title || '').trim())) milestones++;
    const u = t.updated_at ? Date.parse(t.updated_at) : NaN;
    if (!Number.isNaN(u) && now - u < 48 * 3600 * 1000) recent++;
  }
  const raw = tasks.length * 1 + runs * 3 + arts * 2 + milestones * 4 + doneCount * 2 + recent * 1.5;
  return {
    raw: Math.round(raw),
    parts: { tasks: tasks.length, runs, arts, milestones, done: doneCount, recent },
  };
}

/** 当前负责人：未完成任务里出现最多的 assignee；全完成则取任意一条的 assignee；都没有就 null。 */
export function deriveOwner(tasks) {
  const c = {};
  for (const t of tasks) {
    if (!t.assignee) continue;
    if (classify(t.status_raw, t.status) === 'done') continue;
    c[t.assignee] = (c[t.assignee] || 0) + 1;
  }
  const e = Object.entries(c).sort((a, b) => b[1] - a[1]);
  if (e.length) return { name: e[0][0], pending: e[0][1] };
  const any = tasks.find((t) => t.assignee);
  return any ? { name: any.assignee, pending: 0 } : null;
}

/** 当前卡点：优先失败/阻塞的任务，其次带 blocking_reason 的未完成任务；没有就 null。 */
export function deriveStuck(tasks) {
  const open = tasks.filter((t) => classify(t.status_raw, t.status) !== 'done');
  const failed = open.filter((t) => classify(t.status_raw, t.status) === 'failed');
  const blocked = open.filter((t) => t.blocking_reason);
  const pick = failed[0] || blocked[0];
  if (!pick) return null;
  return {
    id: pick.task_id,
    title: cleanTitle(pick.title),
    status: pick.status || null,
    reason: pick.blocking_reason || null,
    assignee: pick.assignee || null,
  };
}

export function deriveProgress(tasks) {
  const counts = { done: 0, running: 0, review: 0, failed: 0, todo: 0, unknown: 0, total: 0 };
  for (const t of tasks) { counts.total++; counts[classify(t.status_raw, t.status)]++; }
  if (counts.total === 0) return { value: null, basis: '该项目下没有任何任务，无法计算', counts };
  const weighted = counts.done + counts.review * 0.75 + counts.running * 0.5;
  return {
    value: Math.round((weighted / counts.total) * 100),
    basis: `已完成 ${counts.done} + 待审核 ${counts.review}×0.75 + 执行中 ${counts.running}×0.5，共 ${counts.total} 项`,
    counts,
  };
}

export function deriveHealth(tasks, updatedAt, nowMs = Date.now()) {
  const lastMs = updatedAt ? Date.parse(updatedAt) : NaN;
  const idleMs = Number.isNaN(lastMs) ? null : nowMs - lastMs;
  const c = { done: 0, running: 0, review: 0, failed: 0, todo: 0, unknown: 0 };
  for (const t of tasks) c[classify(t.status_raw, t.status)]++;
  if (tasks.length === 0) return { state: 'empty', label: '还没开工', idleMs, evidence: '项目下还没有任务' };

  const remaining = c.todo + c.review + c.running;
  if (c.running > 0) return { state: 'active', label: '正在做', idleMs, evidence: `${c.running} 项正在执行` };
  if (c.failed > 0 && remaining > 0) return { state: 'error', label: '有卡住', idleMs, evidence: `${c.failed} 项失败，还有 ${remaining} 项没完成` };
  if (c.review > 0) return { state: 'review', label: '等你确认', idleMs, evidence: `${c.review} 项做完待你审核` };
  if (remaining === 0 && c.done === tasks.length) return { state: 'done', label: '已完成', idleMs, evidence: '全部任务已完成' };
  if (c.failed > 0 && remaining === 0) return { state: 'done', label: '已完成', idleMs, evidence: `全部完成（含 ${c.failed} 次失败重试）` };
  if (idleMs !== null && idleMs > STALE_HOURS * 3600 * 1000) {
    return { state: 'stalled', label: '可能停了', idleMs, evidence: `没在做，已 ${Math.round(idleMs / 3600000)} 小时没动静` };
  }
  return { state: 'waiting', label: '排队中', idleMs, evidence: `${c.todo} 项还没开始` };
}

function span(t) {
  const s = t.created_at ? Date.parse(t.created_at) : NaN;
  const e = t.updated_at ? Date.parse(t.updated_at) : NaN;
  return {
    start: Number.isNaN(s) ? null : new Date(s).toISOString(),
    end: Number.isNaN(e) ? null : new Date(e).toISOString(),
  };
}

/** 子任务标题清洗：去掉技术前缀，让外行看得懂 */
export function cleanTitle(raw) {
  let s = String(raw || '').trim();
  s = s.replace(/^\[[A-Z0-9\-]{1,12}\]\s*/i, '');          // [W1-B] / [P0-3]
  s = s.replace(/^重试[:：]\s*/, '（重试）');
  s = s.replace(/^补齐产物[:：]\s*/, '补齐交付文件：');
  s = s.replace(/\bn-[0-9a-f]{8,}\b/g, '…');                // 任务号
  s = s.replace(/^([MP]\d)[｜|]\s*/, '$1 · ');               // M2｜xxx → M2 · xxx
  return s;
}

export function buildProjects({ projects, tasks, nowMs = Date.now() }) {
  const byProject = new Map();
  for (const t of tasks) {
    const pid = t.project_id || '(未归属)';
    if (!byProject.has(pid)) byProject.set(pid, []);
    byProject.get(pid).push(t);
  }

  const list = [];
  const push = (p, ts) => {
    const progress = deriveProgress(ts);
    const health = deriveHealth(ts, p.updated_at, nowMs);
    const weight = deriveWeight(ts);
    const children = ts.filter((t) => !t.parent_task_id).map((t) => {
      const sub = ts.filter((x) => x.parent_task_id === t.task_id);
      return {
        id: t.task_id,
        title: cleanTitle(t.title),
        rawTitle: t.title,
        status: classify(t.status_raw, t.status),
        statusText: t.status,
        assignee: t.assignee || null,
        progress: typeof t.progress_pct === 'number' ? t.progress_pct : null,
        blockers: t.blocking_reason || null,
        ...span(t),
        subtasks: sub.map((s) => ({
          id: s.task_id, title: cleanTitle(s.title), status: classify(s.status_raw, s.status),
          statusText: s.status, assignee: s.assignee || null, ...span(s),
        })),
      };
    });
    list.push({
      id: p.id,
      name: p.name || p.id,
      summary: summarize(p),
      owner: deriveOwner(ts),
      stuck: deriveStuck(ts),
      taskCount: ts.length,
      weight: weight.raw,
      weightParts: weight.parts,
      progress,
      health,
      children,
      updatedAt: p.updated_at || null,
      createdAt: p.created_at || null,
    });
  };

  for (const p of projects) push(p, byProject.get(p.id) || []);
  for (const [pid, ts] of byProject) {
    if (projects.some((p) => p.id === pid)) continue;
    push({ id: pid, name: pid === '(未归属)' ? '未归类历史任务' : pid, updated_at: ts[0]?.updated_at }, ts);
  }

  // 排序：真实项目 > 测试壳 > 未归类；同级按投入权重，花心思多的在上
  const isTest = (p) => /^\[?(B4-TEST|G-C-E2E|DBOARD)/i.test(String(p.name || ''));
  list.sort((a, b) => {
    const ta = isTest(a) ? 1 : 0, tb = isTest(b) ? 1 : 0;
    if (ta - tb) return ta - tb;
    const ua = a.id === '(未归属)' ? 1 : 0, ub = b.id === '(未归属)' ? 1 : 0;
    if (ua !== ub) return ua - ub;
    return b.weight - a.weight;
  });

  const totals = {
    projects: list.length,
    active: list.filter((p) => p.health.state === 'active').length,
    waiting: list.filter((p) => p.health.state === 'waiting' || p.health.state === 'review').length,
    stalled: list.filter((p) => p.health.state === 'stalled').length,
    error: list.filter((p) => p.health.state === 'error').length,
    done: list.filter((p) => p.health.state === 'done').length,
    empty: list.filter((p) => p.health.state === 'empty').length,
    tasks: tasks.length,
  };

  const events = [];
  for (const p of list) {
    if (!p.updatedAt) continue;
    events.push({
      at: p.updatedAt, projectId: p.id, projectName: p.name, kind: p.health.state,
      text: p.health.state === 'done' ? '这个项目已经完成'
        : p.health.state === 'error' ? p.health.evidence
        : p.health.state === 'active' ? p.health.evidence
        : p.health.label + '：' + p.health.evidence,
    });
  }
  events.sort((a, b) => String(b.at).localeCompare(String(a.at)));

  return { totals, projects: list, events: events.slice(0, 60) };
}

