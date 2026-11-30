#!/usr/bin/env node
/**
 * G 组 T16 · 目标校准器
 *
 * 职责：读基线 + 执行结果 → 判定 → 产出校准建议（不自动改 locked 项）
 *
 * 设计依据（G1 审计结论）：
 *   - DSH Goal 的 authority 边界：agent 不得 edit 目标 → 本器同样不许改 locked
 *   - DSH 的 phase/activation 分离 → 本器只产建议，执行由调用方决定
 *   - 四道防重复试错闸 → 本器 retry 判定沿用「≤2 重试 / ≥3 换方案 / ≥5 升级」+
 *     新增「动作指纹」检测（DSH 缺的一条）
 *
 * 用法：
 *   node calibrate.mjs --event task.completed --payload '<json>'
 *   node calibrate.mjs --selftest
 */
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const HERE = dirname(fileURLToPath(import.meta.url));
const BASELINE = join(HERE, 'goal-baseline.json');
const REVISIONS = join(HERE, 'plan-revisions.jsonl');
const DECISIONS = join(HERE, 'calibration-log.jsonl');

const argv = process.argv.slice(2);
const args = {};
for (let i = 0; i < argv.length; i++) {
  const m = argv[i].match(/^--([\w-]+)=(.*)$/);
  if (m) { args[m[1]] = m[2]; continue; }
  const k = argv[i].match(/^--([\w-]+)$/);
  if (k) args[k[1]] = (argv[i + 1] && !argv[i + 1].startsWith('--')) ? argv[++i] : true;
}

const loadBaseline = () => JSON.parse(readFileSync(BASELINE, 'utf8'));

// 动作指纹：同一任务 + 同一方案 → 同一指纹。DSH 没有这个，我们会话用。
export function actionFingerprint(taskId, planRevision, changeKind = 'retry') {
  return createHash('sha1').update(`${taskId}|${planRevision}|${changeKind}`).digest('hex').slice(0, 12);
}

function log(obj) {
  try { appendFileSync(DECISIONS, JSON.stringify({ at: new Date().toISOString(), ...obj }) + '\n'); } catch {}
}

/**
 * CR2 · 失败分类。不许把所有失败都当重试。
 */
export function classifyFailure(payload) {
  const { error, attempts = 0, error_class = '', samePlanAttempts = 0 } = payload;
  const txt = `${error || ''} ${error_class}`.toLowerCase();

  if (/timeout|timed out|超时/.test(txt)) return { kind: 'retryable', reason: '超时，可重试', needs_human: false };
  if (/enoent|not found|missing|不存在/.test(txt)) return { kind: 'needs_fix', reason: '缺依赖/路径，需修方案', needs_human: false };
  if (/eacces|permission|403|401|unauthorized|forbidden/.test(txt)) return { kind: 'needs_human', reason: '权限问题，需人授权', needs_human: true };
  if (/econnrefused|not listening|连接被拒/.test(txt)) return { kind: 'external', reason: '上游未就绪，等外部条件', needs_human: false };

  if (samePlanAttempts >= 3) return { kind: 'change_plan', reason: `同方案已失败 ${samePlanAttempts} 次，必须换方案`, needs_human: false };
  if (attempts >= 5) return { kind: 'needs_human', reason: `累计失败 ${attempts} 次，升级人决策`, needs_human: true };
  return { kind: 'retryable', reason: '未知原因，允许有限重试', needs_human: false };
}

/**
 * CR8 · 偏离检测。返回 { drifting, reasons[] }
 */
export function detectDrift(baseline, state) {
  const reasons = [];
  const { revisions_since_progress = 0, same_plan_retries = 0, recent_tasks = [], violated_constraints = [] } = state;

  if (revisions_since_progress >= 3) reasons.push(`连续 ${revisions_since_progress} 次改计划未推进任何验收子项`);
  if (same_plan_retries >= 3) reasons.push(`同方案重试 ${same_plan_retries} 次未变`);
  for (const c of violated_constraints) reasons.push(`违反约束：${c}`);

  // 任务与目标的因果关系：用关键词弱判断（不假装能做语义分析）
  const goalWords = ['目标', '派发', '跟踪', '计划', '任务', '验收', '自动'];
  for (const t of recent_tasks) {
    const title = String(t.title || t || '');
    if (title && !goalWords.some(w => title.includes(w))) {
      reasons.push(`任务「${title}」与最终目标无可见因果关联`);
    }
  }
  return { drifting: reasons.length > 0, reasons };
}

/**
 * 主判定：按 trigger 走对应 CR 规则
 */
// 记录型事件：只留痕，不做判定。基线里没有对应 CR 规则，但属合法事件。
const RECORD_ONLY = new Set(['task.created', 'task.dispatched', 'task.progress', 'artifact.created']);

export function calibrate(event, payload, baseline = loadBaseline()) {
  const rule = baseline.calibration_rules.find(r => r.trigger === event);
  if (!rule && !RECORD_ONLY.has(event)) {
    return { ok: false, error: `未知事件 ${event}`, known: [...baseline.calibration_rules.map(r => r.trigger), ...RECORD_ONLY] };
  }

  const base = { ok: true, event, rule_id: rule ? rule.id : 'RECORD_ONLY', needs_human: rule ? rule.needs_human : false, actions: [], plan_change: null };
  const cur = (baseline.adjustable.items?.plan_revision?.value) ?? baseline.adjustable.plan_revision?.value ?? 'V1';

  switch (event) {
    case 'task.completed': {
      const matched = !!payload.artifact_verified || !!payload.artifact_path;
      base.actions.push(matched ? '标记可结算（待人工验收）' : '退回：缺交付物或未校验');
      base.settlement = matched ? 'READY' : 'REJECT';
      break;
    }
    case 'task.failed':
    case 'run.failed': {
      const cls = classifyFailure(payload);
      base.classification = cls;
      base.actions.push(`失败分类：${cls.kind} — ${cls.reason}`);
      base.needs_human = cls.needs_human;
      if (cls.kind === 'change_plan') {
        const next = bumpRevision(cur);
        base.plan_change = { from: cur, to: next, reason: cls.reason };
        base.actions.push(`计划变更 ${cur} → ${next}`);
      }
      base.fingerprint = actionFingerprint(payload.task_id || 'unknown', cur, cls.kind);
      break;
    }
    case 'task.blocked': {
      base.actions.push(payload.blocked_reason ? `阻塞：${payload.blocked_reason}` : '阻塞但未给原因');
      base.actions.push(payload.controllable ? '可调整依赖后继续' : '挂起并报告给人');
      break;
    }
    case 'artifact.verified': {
      const match = payload.match === true;
      base.actions.push(match ? '哈希一致，产物可用' : '哈希不一致，产物作废');
      base.actions.push(match ? '可进入下一阶段' : '需重做该产物');
      base.settlement = match ? 'ACCEPT' : 'VOID';
      break;
    }
    case 'human.decision': {
      const touchesLocked = !!payload.touches_locked;
      base.needs_human = true;
      base.version_bump = touchesLocked ? 'major' : 'minor';
      base.actions.push(touchesLocked ? '⚠️ 触及 locked 项 → 必须人批准后才生效' : '只更新 adjustable，自动生效');
      break;
    }
    case 'planner.response': {
      // 冲突判定：约束常带否定前缀（不/禁止/不得），先剥掉再比对核心词，不能直接整句 includes
      const stripNeg = s => String(s).replace(/^(不|禁止|不得|勿|禁|别)/, '');
      const cons = (baseline.locked?.items?.constraints?.value || []).map(c => ({ raw: c, core: stripNeg(c) }));
      const conflicts = (payload.suggestions || []).filter(s => {
        const t = String(s);
        return cons.some(({ core }) => core.length >= 4 && (t.includes(core) || t.includes(core.slice(0, 6)) || t.includes(core.slice(0, 4))));
      });
      base.actions.push(conflicts.length ? `拒绝 ${conflicts.length} 条与约束冲突的建议` : '建议无冲突，可作 revision 候选');
      base.accepted = (payload.suggestions || []).filter(s => !conflicts.includes(s));
      break;
    }
    case 'goal.drift_check': {
      const d = detectDrift(baseline, payload.state || {});
      base.drift = d;
      base.actions.push(d.drifting ? `检测到偏离（${d.reasons.length} 条）→ 冻结自动派发` : '未检测到偏离');
      break;
    }
    case 'task.progress':
    case 'task.created':
    case 'task.dispatched':
    case 'artifact.created': {
      base.actions.push('记录型事件，无需判定');
      break;
    }
    default:
      base.actions.push('未定义处理，仅记录');
  }
  return base;
}

function bumpRevision(v) {
  const m = /^V(\d+)$/.exec(v || 'V1');
  return m ? `V${parseInt(m[1], 10) + 1}` : 'V1';
}

function recordRevision(change) {
  try { appendFileSync(REVISIONS, JSON.stringify({ at: new Date().toISOString(), ...change }) + '\n'); } catch {}
}

// ── 自测 ───────────────────────────────────────────────
function selftest() {
  const b = loadBaseline();
  const cases = [];
  const T = (name, fn) => { try { cases.push({ name, ok: fn() === true }); } catch (e) { cases.push({ name, ok: false, err: e.message }); } };

  T('CR1 有产物→READY', () => calibrate('task.completed', { artifact_path: 'x', artifact_verified: true }, b).settlement === 'READY');
  T('CR1 无产物→REJECT', () => calibrate('task.completed', {}, b).settlement === 'REJECT');

  T('CR2 超时→retryable', () => classifyFailure({ error: 'prompt timeout after 30000ms' }).kind === 'retryable');
  T('CR2 权限→needs_human', () => classifyFailure({ error: 'HTTP 403 forbidden' }).needs_human === true);
  T('CR2 同方案3次→change_plan', () => classifyFailure({ samePlanAttempts: 3 }).kind === 'change_plan');
  T('CR2 累计5次→needs_human', () => classifyFailure({ attempts: 5 }).needs_human === true);
  T('CR2 不存在→needs_fix', () => classifyFailure({ error: 'ENOENT: no such file' }).kind === 'needs_fix');
  T('CR2 连接被拒→external', () => classifyFailure({ error: 'ECONNREFUSED 127.0.0.1:8080' }).kind === 'external');

  T('CR4 change_plan 触发版本递增', () => {
    const r = calibrate('run.failed', { task_id: 'n-1', samePlanAttempts: 3 }, b);
    return r.plan_change && r.plan_change.to === 'V2';
  });
  T('CR5 哈希一致→ACCEPT', () => calibrate('artifact.verified', { match: true }, b).settlement === 'ACCEPT');
  T('CR5 哈希不一致→VOID', () => calibrate('artifact.verified', { match: false }, b).settlement === 'VOID');
  T('CR6 触及locked→major', () => calibrate('human.decision', { touches_locked: true }, b).version_bump === 'major');
  T('CR6 未触及→minor', () => calibrate('human.decision', {}, b).version_bump === 'minor');

  T('CR8 无偏离', () => detectDrift(b, { revisions_since_progress: 0 }).drifting === false);
  T('CR8 计划空转→偏离', () => detectDrift(b, { revisions_since_progress: 3 }).drifting === true);
  T('CR8 违反约束→偏离', () => detectDrift(b, { violated_constraints: ['新建第二套账本'] }).drifting === true);
  T('CR8 无关任务→偏离', () => detectDrift(b, { recent_tasks: [{ title: '整理桌面图标' }] }).drifting === true);

  T('未知事件被拒', () => calibrate('bogus.event', {}, b).ok === false);
  T('记录型事件不判定', () => calibrate('task.created', {}, b).actions[0].includes('记录型'));

  // 指纹稳定性
  T('指纹稳定', () => actionFingerprint('n-1', 'V1', 'retry') === actionFingerprint('n-1', 'V1', 'retry'));
  T('指纹随方案变', () => actionFingerprint('n-1', 'V1', 'retry') !== actionFingerprint('n-1', 'V2', 'retry'));

  const pass = cases.filter(c => c.ok).length;
  console.log(`\n=== T16 校准器自测 ===`);
  for (const c of cases) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.err ? ' | ' + c.err : ''}`);
  console.log(`\n汇总：${pass}/${cases.length} 通过`);
  return pass === cases.length;
}

// ── 入口 ───────────────────────────────────────────────
if (args.selftest) {
  process.exit(selftest() ? 0 : 1);
} else if (args.event) {
  const payload = args.payload ? JSON.parse(args.payload) : {};
  const result = calibrate(args.event, payload);
  if (result.plan_change) recordRevision(result.plan_change);
  log(result);
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
} else {
  console.log('用法：node calibrate.mjs --selftest | --event <name> [--payload <json>]');
}
