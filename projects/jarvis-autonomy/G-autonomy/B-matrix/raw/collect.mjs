// 汇总 B-matrix 本轮所有 Run 的真实返回，生成 实测证据.json
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const RUNS_DIR = 'D:/DSH_Cache/cache/tmp/team-workspace-v2/B-cli/runs';
const OUT = 'D:/DSH_Cache/cache/tmp/team-workspace-v2/G-autonomy/B-matrix/实测证据.json';
const IDs = [
  ['run-mx2txwzm-1eaebebc1878', 'BM-PROBE', '1 插件 / 2 技能目录 / 3 MCP 工具面 / 11a 浏览器工具 / 12 T0'],
  ['run-mx2tz8vl-720da2230a25', 'BM-FS-SHELL', '6 cwd / 7 文件读写改 / 8 shell'],
  ['run-mx2u30ag-6ce1681def88', 'BM-MCP-WEB', '3 MCP fixture+codegraph / 11b web_fetch / 11c web_search'],
  ['run-mx2u6ajh-56e219c7baf6', 'BM-PRESET-BROWSER', '4 自定义 preset / 11a ego-browser'],
  ['run-mx2ua6de-4ee40634138a', 'RESUME', '9 会话历史恢复'],
  ['run-mx2ue79n-6b9019fb2909', 'BM-MODELCFG', '5 外部模型配置切换'],
  ['run-mx2ufssg-31ef96673346', 'BM-SKILL-READ', '2 技能正文实读'],
  ['run-mx2uktbc-0f3b99df0f49', 'BM-BROWSER', '11a 浏览器页面导航（第一次，超时）'],
  ['run-mx2uoimd-8d31c2e3eff2', 'BM-BROWSER-2', '11a 浏览器页面导航（重试，成功）'],
];

const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const readEvents = (p) => {
  try {
    return fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
};

const stat = {};
try {
  const acp = JSON.parse(fs.readFileSync('I:/DSHHome-rc3/profiles/acp/package.json', 'utf8'));
  const desk = JSON.parse(fs.readFileSync('I:/DSHHome-rc3/profiles/desktop/package.json', 'utf8'));
  stat.acp_bundles = acp.dsh.profile.bundles;
  stat.desktop_bundle_count = desk.dsh.profile.bundles.length;
} catch (e) { stat.bundle_error = String(e); }
try {
  const dump = fs.readFileSync('D:/DSH_Cache/cache/tmp/team-workspace-v2/G-autonomy/B-matrix/raw/acp-dump-config.txt', 'utf8').split('\n');
  stat.dump_plugin_rows = dump.filter((l) => /^- id: /.test(l)).length;
  stat.dump_bundle_headers = dump.filter((l) => /^# ==/.test(l));
} catch (e) { stat.dump_error = String(e); }
const countSkill = (dir) => {
  try { return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && fs.existsSync(path.join(dir, d.name, 'SKILL.md'))).map((d) => d.name); }
  catch { return []; }
};
stat.skills_dsh_home_dirs = (() => { try { return fs.readdirSync('I:/DSHHome-rc3/skills', { withFileTypes: true }).filter((d) => d.isDirectory()).length; } catch { return -1; } })();
stat.skills_dsh_home_readable = countSkill('I:/DSHHome-rc3/skills');
stat.skills_user_root_readable = countSkill('F:/Users/Administrator/.agents/skills');
stat.skills_preset_shipped = countSkill('J:/dsh-022rc3/packages/preset/agent-preset/skills');
stat.master_md_bytes = (() => { try { return fs.statSync('I:/DSHHome-rc3/MASTER.md').size; } catch { return -1; } })();
stat.agents_md_bytes = (() => { try { return fs.statSync('I:/DSHHome-rc3/AGENTS.md').size; } catch { return -1; } })();
stat.master_rules_target_entries = (() => { try { return fs.readdirSync('G:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-master-rules', { recursive: true }); } catch (e) { return String(e); } })();
stat.agent_presets_pkg_entries = (() => { try { return fs.readdirSync('I:/DSHHome-rc3/profiles/node_modules/@deepseek-ai/dsh-agent-presets'); } catch (e) { return String(e); } })();
stat.desktop_side_file = (() => {
  try { const b = fs.readFileSync('D:/DSH_Cache/cache/tmp/team-workspace-v2/G-autonomy/B-matrix/work/desktop-side-probe.txt');
    return { bytes: b.length, sha256: createHash('sha256').update(b).digest('hex') }; } catch (e) { return String(e); }
})();
stat.cli_file = (() => {
  try { const b = fs.readFileSync('D:/DSH_Cache/cache/tmp/team-workspace-v2/G-autonomy/B-matrix/work/bm-fs-probe.txt');
    const h = (x) => createHash('sha256').update(x).digest('hex');
    return { bytes: b.length, sha256_now: h(b), sha256_first_41_bytes: h(b.subarray(0, 41)) }; } catch (e) { return String(e); }
})();
stat.endpoints_sha256 = (() => { try { const b = fs.readFileSync('D:/DSH_Cache/cache/tmp/plane-arch/w1/api-endpoints.json'); return createHash('sha256').update(b).digest('hex'); } catch { return null; } })();
stat.endpoints_active = (() => { try { return JSON.parse(fs.readFileSync('D:/DSH_Cache/cache/tmp/plane-arch/w1/api-endpoints.json', 'utf8')).active; } catch { return null; } })();
stat.mcp_fixture_file = 'D:/DSH_Cache/cache/tmp/team-workspace-v2/B-cli/fixtures/mcp-fixture.mjs';
stat.ego_probe_script = 'D:/DSH_Cache/cache/tmp/team-workspace-v2/G-autonomy/B-matrix/work/ego-probe.mjs';

const out = { 生成时间: new Date().toISOString(), 环境: {
  DSH检出: 'J:\\dsh-022rc3', DSH_HOME: 'I:\\DSHHome-rc3',
  Desktop_profile: 'I:\\DSHHome-rc3\\profiles\\desktop', CLI_profile: 'I:\\DSHHome-rc3\\profiles\\acp',
  适配层: 'D:\\DSH_Cache\\cache\\tmp\\team-workspace-v2\\B-cli',
  接口真源: 'D:\\DSH_Cache\\cache\\tmp\\plane-arch\\w1\\api-endpoints.json',
}, 运行: [] };

for (const [runId, taskId, covers] of IDs) {
  const dir = path.join(RUNS_DIR, runId);
  if (!fs.existsSync(dir)) { out.运行.push({ runId, taskId, covers, 缺失: '本次未生成该 run 目录' }); continue; }
  const res = readJson(path.join(dir, 'result.json'));
  const spec = readJson(path.join(dir, 'spec.json'));
  const ev = readEvents(path.join(dir, 'events.ndjson'));
  const stderr = ev.filter((e) => e.kind === 'stderr' && e.text).map((e) => e.text.trim());
  const tools = ev.filter((e) => e.kind === 'tool_call').map((e) => ({ at: e.at, tool: e.tool, title: e.title, status: e.status }));
  const phases = ev.filter((e) => e.kind === 'phase').map((e) => ({ at: e.at, phase: e.phase }));
  out.运行.push({
    runId, taskId, covers,
    命令: spec ? { args: spec.args, cwd: spec.cwd, preset: spec.preset } : null,
    开始: ev.find((e) => e.kind === 'phase')?.at ?? null,
    结束: ev.find((e) => e.kind === 'succeeded' || e.kind === 'failed' || e.kind === 'cancelled')?.at ?? null,
    阶段: phases,
    结果: res ? {
      ok: res.ok, status: res.status, sessionId: res.sessionId, cwd: res.cwd, preset: res.preset,
      provider: res.provider, model: res.model, baseURL: res.baseURL,
      turns: res.turns, stopReason: res.stopReason, toolCallCount: res.toolCallCount,
      durationMs: res.durationMs, error: res.error, artifacts: res.artifacts,
      configOptions: res.configOptions,
    } : null,
    工具调用: tools,
    stderr原文: stderr,
    模型回答原文: res?.assistantText ?? null,
  });
}
out.静态事实 = stat;
fs.writeFileSync(OUT, JSON.stringify(out, null, 2), 'utf8');
console.log('written', OUT, 'runs=', out.运行.length);
for (const r of out.运行) console.log(r.runId, r.结果?.status ?? 'n/a', 'tools=', r.结果?.toolCallCount ?? 'n/a', 'chars=', (r.模型回答原文 || '').length);


