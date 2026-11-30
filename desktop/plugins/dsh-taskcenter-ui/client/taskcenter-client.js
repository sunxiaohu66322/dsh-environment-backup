/**
 * dsh-taskcenter-ui —— client 半：「任务管理」面板。
 *
 * 数据全部来自 host 半的同源代理 /api/taskcenter/*（→ 9134 任务图谱），
 * 零演示数据、零后台 AI。拉取失败时保留最后成功数据并明示时间，不假装最新。
 *
 * 结构（修订版任务书第三节）：
 *   顶部   项目概况（目标 / 整体完成度 / 当前阶段 / 下一步 / 阻塞 / 更新时间）
 *   中部   七阶段 SVG 路线图（六状态色 + 当前阶段高亮 + 点击看详情）
 *   提醒   关键问题（阻塞 / 连续结算无进展 / 完成未验证 / 待确认推进）
 *   侧栏   选中阶段详情（完成条件 + 任务 + 支线）
 *   底部   折叠区：待确认变更（人工拍板）/ 变更历史 / 全部任务
 */
window.__ModuleLoader__.load({
	id: 'dsh-taskcenter-ui',
	factory: (require) => {
		var module = { exports: {} }
		var exports = module.exports
		Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })
		const React = require('react')
		const h = React.createElement
		const Frag = React.Fragment
		const { useState, useEffect, useMemo } = React

		const PANEL_ID = 'taskcenter'
		const POLL_MS = 30000
		const BUILD = 'taskcenter-client-2026-10-25b-import-log'

		// ───────────────────────── 样式（一次性注入） ─────────────────────────
		const CSS = `
.tcx-root{display:flex;flex-direction:column;gap:12px;padding:16px;color:var(--dsw-alias-label-primary,#e5e7eb);font-size:14px;line-height:1.6}
.tcx-root *,.tcx-root *::before,.tcx-root *::after{box-sizing:border-box}
.tcx-dim{color:var(--dsw-alias-label-secondary,#9ca3af)}
.tcx-small{font-size:12px}
.tcx-card{border:1px solid var(--dsw-alias-border-l2,#374151);border-radius:12px;background:var(--dsw-alias-bg-layer-3,#111827);padding:12px 16px}
.tcx-row{display:flex;flex-wrap:wrap;gap:8px 18px;align-items:center}
.tcx-grow{flex:1;min-width:200px}
.tcx-name{font-size:17px;font-weight:600}
.tcx-goal{color:var(--dsw-alias-label-secondary,#9ca3af);margin-top:2px}
.tcx-pct{font-size:22px;font-weight:700;color:var(--dsw-alias-brand-primary,#3b82f6)}
.tcx-chip{display:inline-flex;align-items:center;gap:6px;border-radius:999px;padding:2px 10px;font-size:12px;white-space:nowrap;border:1px solid transparent}
.tcx-c-done{background:rgba(22,163,74,.14);color:#4ade80;border-color:rgba(74,222,128,.4)}
.tcx-c-current{background:rgba(37,99,235,.14);color:#60a5fa;border-color:rgba(96,165,250,.4)}
.tcx-c-unverified{background:rgba(217,119,6,.14);color:#fbbf24;border-color:rgba(251,191,36,.4)}
.tcx-c-blocked{background:rgba(220,38,38,.14);color:#f87171;border-color:rgba(248,113,113,.4)}
.tcx-c-rework{background:rgba(234,88,12,.14);color:#fb923c;border-color:rgba(251,146,60,.4)}
.tcx-c-pending{background:rgba(100,116,139,.16);color:#94a3b8;border-color:rgba(148,163,184,.35)}
.tcx-warn{border:1px solid rgba(248,113,113,.45);background:rgba(220,38,38,.08);border-radius:10px;padding:10px 14px}
.tcx-warn li{margin:2px 0}
.tcx-ok{color:var(--dsw-alias-label-secondary,#9ca3af)}
.tcx-stale{border:1px solid rgba(251,191,36,.5);background:rgba(217,119,6,.12);border-radius:10px;padding:8px 14px;color:#fbbf24}
.tcx-mapwrap{overflow-x:auto;padding-bottom:4px}
.tcx-map{display:block;min-width:1050px}
.tcx-node{cursor:pointer}
.tcx-node:hover .tcx-nrect{filter:brightness(1.25)}
.tcx-ntext{fill:var(--dsw-alias-label-primary,#e5e7eb);font-size:13px;font-weight:600;text-anchor:middle}
.tcx-ntext-sub{fill:var(--dsw-alias-label-secondary,#9ca3af);font-size:11px;text-anchor:middle}
.tcx-npct{fill:var(--dsw-alias-label-primary,#e5e7eb);font-size:12px;text-anchor:middle;font-weight:600}
.tcx-nbadge{fill:#60a5fa;font-size:11px;font-weight:700;text-anchor:middle}
.tcx-arrow{stroke:var(--dsw-alias-label-dimmed,#6b7280);stroke-width:2;fill:none}
.tcx-arrowhead{fill:var(--dsw-alias-label-dimmed,#6b7280)}
.tcx-legend{display:flex;flex-wrap:wrap;gap:6px 14px;margin-top:6px}
.tcx-dot{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:5px;vertical-align:-1px}
.tcx-sel{outline:2px solid var(--dsw-alias-brand-primary,#3b82f6);outline-offset:2px}
.tcx-task{display:flex;gap:8px;align-items:flex-start;padding:5px 0;border-bottom:1px dashed var(--dsw-alias-border-l2,#37415133)}
.tcx-task:last-child{border-bottom:none}
.tcx-task .t{flex:1;min-width:0;word-break:break-all}
.tcx-tag{display:inline-block;border-radius:5px;padding:0 6px;font-size:11px;margin-left:6px;background:rgba(148,163,184,.18);color:#cbd5e1}
.tcx-tag-side{background:rgba(168,85,247,.16);color:#c4b5fd}
.tcx-tag-pend{background:rgba(217,119,6,.18);color:#fbbf24}
.tcx-btn{appearance:none;font:inherit;cursor:pointer;border-radius:8px;padding:5px 14px;border:1px solid var(--dsw-alias-border-l2,#374151);background:transparent;color:inherit}
.tcx-btn:hover:not(:disabled){border-color:var(--dsw-alias-label-dimmed)}
.tcx-btn:disabled{opacity:.45;cursor:default}
.tcx-btn-acc{background:var(--dsw-alias-label-primary,#e5e7eb);color:var(--dsw-alias-bg-layer-3,#111827);border-color:transparent;font-weight:600}
.tcx-btn-rej{color:#f87171;border-color:rgba(248,113,113,.45)}
.tcx-btn-sm{padding:3px 10px;font-size:12px}
.tcx-details{border:1px solid var(--dsw-alias-border-l2,#374151);border-radius:12px;background:var(--dsw-alias-bg-layer-3,#111827);padding:0}
.tcx-details>summary{cursor:pointer;padding:10px 16px;font-weight:600;list-style:none}
.tcx-details>summary::before{content:'▸ ';color:var(--dsw-alias-label-tertiary)}
.tcx-details[open]>summary::before{content:'▾ '}
.tcx-details .body{padding:0 16px 12px}
.tcx-cs{border:1px solid var(--dsw-alias-border-l2,#374151);border-radius:10px;padding:8px 12px;margin:6px 0}
.tcx-cs .btns{display:flex;gap:8px;margin-top:6px}
.tcx-hist{display:flex;gap:10px;padding:4px 0;border-bottom:1px dashed #37415133;font-size:12.5px}
.tcx-hist .k{min-width:96px;color:var(--dsw-alias-label-secondary,#9ca3af)}
/* ── FLOW 大图入口（主界面唯一地图入口：只给按钮+可复制 URL，不做缩略图） ── */
.tcx-flowlaunch{margin:8px 0;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2,#374151);border-radius:10px;background:linear-gradient(180deg,rgba(59,130,246,.10),rgba(59,130,246,.02))}
.tcx-fl-row{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.tcx-fl-open{font-weight:600;font-size:13px}
.tcx-fl-urlbox{margin-top:7px}
.tcx-fl-url{display:block;width:100%;box-sizing:border-box;padding:5px 8px;border-radius:6px;background:rgba(0,0,0,.28);border:1px solid var(--dsw-alias-border-l2,#374151);font-size:11.5px;color:#93c5fd;overflow-x:auto;white-space:nowrap}
.tcx-fl-note{margin-top:4px}
.tcx-navmeta{margin-top:5px;border:none;padding:0;background:transparent}
.tcx-navmeta>summary{padding:1px 0;font-size:11.5px;opacity:.72}
/* ── 页签（概览 / 资料 / 暂缓池） ── */
.tcx-tabs{display:flex;gap:2px;margin:0 0 8px;border-bottom:1px solid var(--dsw-alias-border-l2,#374151)}
.tcx-tab{cursor:pointer;border:none;background:transparent;color:var(--dsw-alias-label-secondary,#9ca3af);font:inherit;font-size:12.5px;padding:5px 10px;border-bottom:2px solid transparent;margin-bottom:-1px}
.tcx-tab:hover{color:var(--dsw-alias-label-primary,#e5e7eb)}
.tcx-tab.on{color:#60a5fa;border-bottom-color:#3b82f6;font-weight:600}
.tcx-tab .n{opacity:.7;margin-left:4px}
/* ── 资料 ── */
.tcx-doc{display:flex;gap:8px;align-items:center;padding:5px 0;border-bottom:1px dashed #37415133;font-size:12.5px}
.tcx-doc:last-child{border-bottom:none}
.tcx-doc .nm{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer}
.tcx-doc .nm:hover{color:#60a5fa;text-decoration:underline}
.tcx-doc .mt{color:var(--dsw-alias-label-secondary,#9ca3af);white-space:nowrap;font-size:11.5px}
.tcx-pre{max-height:300px;overflow:auto;white-space:pre-wrap;word-break:break-word;background:var(--dsw-alias-bg-layer-3,#111827);border:1px solid var(--dsw-alias-border-l2,#374151);border-radius:8px;padding:8px 10px;font-size:12px;line-height:1.55;font-family:ui-monospace,Consolas,monospace;margin-top:6px}
.tcx-img{max-width:100%;max-height:340px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,#374151);margin-top:6px;display:block}
/* ── 暂缓池 ── */
.tcx-gcard{border:1px solid var(--dsw-alias-border-l2,#374151);border-radius:10px;padding:8px 10px;margin:6px 0}
.tcx-ghead{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.tcx-gA{background:rgba(22,163,74,.14);color:#4ade80;border-color:rgba(74,222,128,.4)}
.tcx-gB{background:rgba(37,99,235,.14);color:#60a5fa;border-color:rgba(96,165,250,.4)}
.tcx-gC{background:rgba(217,119,6,.14);color:#fbbf24;border-color:rgba(251,191,36,.4)}
.tcx-gD{background:rgba(100,116,139,.16);color:#94a3b8;border-color:rgba(148,163,184,.35)}
.tcx-gE{background:rgba(220,38,38,.14);color:#f87171;border-color:rgba(248,113,113,.4)}
.tcx-syncbar{display:flex;gap:10px;align-items:center;flex-wrap:wrap;font-size:11.5px;color:var(--dsw-alias-label-secondary,#9ca3af);margin-top:2px}
.tcx-empty{text-align:center;padding:48px 16px}
.tcx-err{border:1px solid rgba(248,113,113,.5);background:rgba(220,38,38,.08);border-radius:10px;padding:8px 14px;color:#f87171}
.tcx-projsel{max-width:340px;font:inherit;color:inherit;background:var(--dsw-alias-bg-layer-2,#1f2937);border:1px solid var(--dsw-alias-border-l2,#374151);border-radius:8px;padding:4px 8px}
.tcx-selectbtn{cursor:pointer;padding:6px 8px;border-radius:8px;border:1px solid transparent;background:transparent;color:inherit;font:inherit}
.tcx-selectbtn.on{border-color:var(--dsw-alias-brand-primary,#3b82f6);background:rgba(59,130,246,.12)}
/* ── 悬浮窗形态（照 dsh-purge：输入框右侧按钮 + shell.overlay 浮卡） ── */
.tcx-float{position:fixed;right:18px;bottom:18px;width:360px;max-height:min(72vh,640px);overflow:auto;z-index:9999;
	border:1px solid var(--dsw-alias-border-l2,#374151);border-radius:14px;box-shadow:0 12px 40px rgba(0,0,0,.45);
	background:var(--dsw-alias-bg-layer-2,#1f2937);padding:14px 16px}
.tcx-float .tcx-name{font-size:15px}
.tcx-float .tcx-pct{font-size:18px}
/* 右侧「项目地图」面板：占满右侧竖长区域的全部宽高，不留白边、不裁切 */
.tcx-flowpane{width:100%;height:100%;min-height:0;display:flex;flex-direction:column;overflow:hidden}
.tcx-flowframe{flex:1 1 auto;width:100%;height:100%;min-height:420px;border:0;display:block;background:#0b0f14}
.tcx-flowpane-empty{padding:16px;justify-content:center;align-items:flex-start;gap:2px}
.tcx-floathead{display:flex;align-items:center;gap:8px;margin-bottom:8px}
.tcx-floatclose{margin-left:auto;cursor:pointer;border:none;background:transparent;color:var(--dsw-alias-label-secondary,#9ca3af);font-size:16px;padding:2px 6px}
.tcx-floatclose:hover{color:var(--dsw-alias-label-primary,#e5e7eb)}
.tcx-dockbtn{cursor:pointer;border:1px solid var(--dsw-alias-border-l2,#374151);background:transparent;color:var(--dsw-alias-label-secondary,#9ca3af);
	border-radius:8px;padding:3px 9px;font:inherit;font-size:12px;white-space:nowrap}
.tcx-dockbtn:hover{color:var(--dsw-alias-label-primary,#e5e7eb);border-color:var(--dsw-alias-label-dimmed)}
.tcx-dockbtn.on{color:#60a5fa;border-color:rgba(96,165,250,.5);background:rgba(59,130,246,.12)}
.tcx-navbox{border:1px solid var(--dsw-alias-border-l2,#374151);border-radius:8px;padding:7px 9px;margin:0 0 6px}
.tcx-navbox .tcx-navname{font-weight:600;margin-left:6px}
.tcx-navbox .tcx-navbind{margin-top:5px;display:flex;flex-wrap:wrap;gap:5px}
/* 地址卡：每个对话绑定的项目不同 → 这里给出的 FLOW 地址也不同，直接复制即用 */
.tcx-addrs{border:1px solid var(--dsw-alias-border-l2,#374151);border-radius:8px;padding:8px 9px;margin:0 0 6px;
	background:rgba(59,130,246,.05)}
.tcx-addrs-h{display:flex;align-items:center;gap:6px;margin-bottom:5px;font-size:12px;
	color:var(--dsw-alias-label-secondary,#9ca3af)}
.tcx-addrs-h b{color:var(--dsw-alias-label-primary,#e5e7eb);font-size:13px}
.tcx-addr{display:flex;align-items:flex-start;gap:6px;padding:3px 0;
	border-top:1px dashed var(--dsw-alias-border-l2,#2b3444)}
.tcx-addr:first-of-type{border-top:none}
.tcx-addr-k{flex:0 0 72px;font-size:11px;color:var(--dsw-alias-label-dimmed,#6b7280);padding-top:3px;white-space:nowrap}
.tcx-addr-v{flex:1;min-width:0;display:flex;align-items:flex-start;gap:5px}
.tcx-addr-v code{flex:1;min-width:0;font-size:11px;line-height:1.45;padding:2px 5px;border-radius:4px;
	background:var(--dsw-alias-bg-layer-3,#111827);border:1px solid var(--dsw-alias-border-l2,#2b3444);
	color:var(--dsw-alias-label-primary,#d1d5db);
	word-break:break-all;user-select:all;cursor:text}
.tcx-addr-v button{flex:0 0 auto;padding:1px 6px;font-size:11px}
.tcx-mini{display:flex;gap:4px;margin:2px 0 6px}
.tcx-mini-cell{flex:1;height:26px;border-radius:6px;display:flex;align-items:center;justify-content:center;
	font-size:11px;font-weight:700;color:var(--dsw-alias-label-secondary,#9ca3af);
	background:var(--dsw-alias-bg-layer-3,#111827);border:1px solid var(--dsw-alias-border-l2,#374151)}
.tcx-mini-cell.full{background:rgba(22,163,74,.18);color:#4ade80;border-color:rgba(74,222,128,.4)}
.tcx-mini-cell.cur{color:#60a5fa;border-color:rgba(96,165,250,.65);box-shadow:0 0 0 1px rgba(96,165,250,.5)}
.tcx-mini-cell.blocked{background:rgba(220,38,38,.14);color:#f87171;border-color:rgba(248,113,113,.4)}
@media (prefers-reduced-motion:reduce){.tcx-node{transition:none}}
`
		function installStyle() {
			try {
				if (document.getElementById('tcx-style')) return
				const tag = document.createElement('style')
				tag.id = 'tcx-style'
				tag.dataset.plugin = 'dsh-taskcenter-ui'
				tag.textContent = CSS
				document.head.appendChild(tag)
			} catch { /* 无 head 的环境（测试）静默 */ }
		}

		// ───────────────────────── 工具 ─────────────────────────
		function parseDetail(text) {
			try { return JSON.parse(text || '{}') } catch { return {} }
		}
		function evLevel(task) {
			try { return (JSON.parse(task.evidence || '{}').level) || 'unknown' } catch { return 'unknown' }
		}
		const EV_ZH = { verified: '已验证', agent: 'Agent报告', implemented: '仅实施', planned: '仅有计划', unknown: '未验证' }
		const ST_ZH = { DONE: '已完成', ACTIVE: '进行中', BLOCKED: '阻塞', TODO: '未开始' }
		const TT_ZH = { main: '主线', sub: '子任务', sideline: '支线', indep: '独立' }
		const CS_KIND_ZH = { settle: '进度结算', stage_rollback: '阶段回退', project_created: '建项目' }
		const CS_STATUS_ZH = { applied: '已应用', needs_confirm: '待确认', rejected: '已拒绝', failed: '失败' }
		function fmtTime(iso) {
			if (!iso) return '—'
			try {
				const d = new Date(iso)
				const p = (n) => String(n).padStart(2, '0')
				return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
			} catch { return String(iso) }
		}
		function hhmmss(d) {
			const p = (n) => String(n).padStart(2, '0')
			return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
		}

		// ───────────────────────── 状态推导（全部来自真实字段） ─────────────────────────
		/** 主线任务：支线/独立不计入主线（服务端已隔离，界面口径一致） */
		function mainline(tasks) {
			return (tasks || []).filter((t) => t.task_type !== 'sideline' && t.task_type !== 'indep')
		}
		/** 最近一次阶段回退落点；无则 -1。用于标记「返工中」。 */
		function rollbackTo(p) {
			const cs = (p.changesets || []).find((c) => c.kind === 'stage_rollback')
			if (!cs) return -1
			const m = /阶段回退\s*\d+\s*→\s*(\d+)/.exec(cs.summary || '')
			return m ? Number(m[1]) : -1
		}
		/**
		 * 六状态：done 已验证完成 / current 进行中 / unverified 待验证 /
		 * blocked 有阻塞 / rework 返工中 / pending 未开始
		 */
		function stageStatus(p, i) {
			const tasks = mainline((p.tasks || []).filter((t) => t.stage_no === i))
			if (i < p.current_stage) return 'done'
			if (i === p.current_stage) {
				if (tasks.some((t) => t.status === 'BLOCKED')) return 'blocked'
				const st = (p.stage_plan || [])[i] || {}
				if ((st.pct || 0) >= 100) {
					const allVerified = tasks.length > 0 && tasks.every((t) => t.status === 'DONE' && evLevel(t) === 'verified')
					return allVerified ? 'unverified' : 'unverified' // 已满：等人工确认推进（待验证/待推进）
				}
				if (rollbackTo(p) === i) return 'rework'
				return 'current'
			}
			if (tasks.some((t) => t.status === 'BLOCKED')) return 'blocked'
			return 'pending'
		}
		const STAGE_STATUS_ZH = {
			done: '已验证完成', current: '进行中', unverified: '待验证',
			blocked: '有阻塞', rework: '返工中', pending: '未开始',
		}
		const STAGE_COLOR = {
			done: '#4ade80', current: '#60a5fa', unverified: '#fbbf24',
			blocked: '#f87171', rework: '#fb923c', pending: '#94a3b8',
		}

		/** 当前最重要的下一步（规则推导，不编造） */
		function nextStep(p) {
			const cur = p.current_stage
			const tasks = mainline((p.tasks || []).filter((t) => t.stage_no === cur))
			const blocked = tasks.find((t) => t.status === 'BLOCKED')
			if (blocked) return { kind: 'blocked', text: `解除「${blocked.title}」的阻塞` + (blocked.blocking_reason ? `：${blocked.blocking_reason}` : '') }
			const pend = (p.tasks || []).find((t) => t.stage_no === cur && t.pending === 1)
			if (pend) return { kind: 'pending', text: `确认任务「${pend.title}」（AI 提的待确认卡）` }
			const doing = tasks.filter((t) => t.status === 'ACTIVE').sort((a, b) => (a.progress || 0) - (b.progress || 0))
			if (doing.length > 0) {
				const t = doing[0]
				return { kind: 'active', text: `推进「${t.title}」（当前 ${t.progress || 0}%）` }
			}
			if (tasks.length > 0 && tasks.every((t) => t.status === 'DONE')) {
				return { kind: 'waitconfirm', text: '本阶段已满足推进条件 —— 在下方「待确认变更」里拍板推进' }
			}
			if (tasks.length === 0) return { kind: 'empty', text: '本阶段暂无挂接任务 —— 在 DSH 对话中调用「项目进度管理」技能提交证据' }
			return { kind: 'idle', text: '在 DSH 对话中提交本轮执行结果并调用结算 Skill' }
		}

		/** 关键问题提醒（只报有记录支撑的事，不猜「跑偏」） */
		function warnings(p) {
			const out = []
			const curTasks = (p.tasks || []).filter((t) => t.stage_no === p.current_stage)
			const blocked = curTasks.filter((t) => t.status === 'BLOCKED' && t.task_type !== 'sideline' && t.task_type !== 'indep')
			if (blocked.length > 0) {
				out.push(`关键阻塞：当前阶段有 ${blocked.length} 个主线任务被阻塞` + (blocked[0].blocking_reason ? `（如：${blocked[0].blocking_reason}）` : ''))
			}
			const unverified = (p.tasks || []).filter((t) => t.status === 'DONE' && evLevel(t) !== 'verified')
			if (unverified.length > 0) {
				out.push(`待验证：${unverified.length} 个任务标记完成但证据不足（Agent 报告 ≠ 实际验证）`)
			}
			let flat = 0
			for (const cs of p.changesets || []) {
				if (cs.kind !== 'settle') continue
				const d = parseDetail(cs.detail)
				if ((d.changed || []).length === 0) flat += 1
				else break
			}
			if (flat >= 2) out.push(`停滞信号：最近 ${flat} 次结算没有任何实际进展（重复证据不重算，连续无变化）`)
			const pendingCs = (p.changesets || []).filter((c) => c.status === 'needs_confirm')
			if (pendingCs.length > 0) out.push(`等你拍板：有 ${pendingCs.length} 个高风险变更（阶段推进等）待确认`)
			return out
		}

		// ───────────────────────── API ─────────────────────────
		async function api(path, body) {
			const res = await fetch(path, body === undefined
				? { cache: 'no-store' }
				: { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
			const data = await res.json().catch(() => null)
			if (!res.ok || !data) throw new Error('HTTP ' + res.status)
			return data
		}

		// ───────────────────────── 小组件 ─────────────────────────
		function Chip({ status, text }) {
			return h('span', { className: 'tcx-chip tcx-c-' + status }, text)
		}
		function TaskRow({ t }) {
			const ev = evLevel(t)
			const st = t.status === 'DONE'
				? (ev === 'verified' ? h(Chip, { status: 'done', text: '已验证完成' }) : h(Chip, { status: 'unverified', text: '待验证' }))
				: t.status === 'BLOCKED' ? h(Chip, { status: 'blocked', text: '阻塞' })
					: t.status === 'ACTIVE' ? h(Chip, { status: 'current', text: `进行中 ${t.progress || 0}%` })
						: h(Chip, { status: 'pending', text: '未开始' })
			return h('div', { className: 'tcx-task' },
				h('div', { className: 't' },
					t.title,
					t.pending === 1 ? h('span', { className: 'tcx-tag tcx-tag-pend' }, '待确认') : null,
					t.task_type === 'sideline' || t.task_type === 'indep'
						? h('span', { className: 'tcx-tag tcx-tag-side' }, TT_ZH[t.task_type] || t.task_type) : null,
					h('span', { className: 'tcx-small tcx-dim' }, `　证据：${EV_ZH[ev] || ev}`)),
				st,
				t.status === 'BLOCKED' && t.blocking_reason
					? h('div', { className: 'tcx-small tcx-dim', style: { width: '100%' } }, '阻塞原因：' + t.blocking_reason)
					: null)
		}
		function Legend() {
			return h('div', { className: 'tcx-legend tcx-small' },
				Object.keys(STAGE_STATUS_ZH).map((k) =>
					h('span', { key: k }, h('i', { className: 'tcx-dot', style: { background: STAGE_COLOR[k] } }), STAGE_STATUS_ZH[k])))
		}

		/** 七阶段 SVG 路线图 */
		function Roadmap({ p, selected, onPick }) {
			const plan = p.stage_plan || []
			const W = plan.length * 150
			const nodes = []
			const arrows = []
			for (let i = 0; i < plan.length; i++) {
				const st = plan[i] || {}
				const status = stageStatus(p, i)
				const color = STAGE_COLOR[status]
				const x = i * 150
				const name = String(st.name || '').length > 7 ? String(st.name || '').slice(0, 7) + '…' : String(st.name || '')
				nodes.push(h('g', {
					key: i, className: 'tcx-node' + (selected === i ? ' tcx-sel' : ''),
					transform: `translate(${x},0)`, onClick: () => onPick(i),
				},
					i === p.current_stage ? h('text', { x: 75, y: 13, className: 'tcx-nbadge' }, '▶ 当前阶段') : null,
					h('rect', {
						className: 'tcx-nrect', x: 10, y: 18, width: 130, height: 64, rx: 10,
						fill: color, fillOpacity: 0.10, stroke: color, strokeWidth: selected === i ? 2.5 : 1.5,
					}),
					h('text', { x: 75, y: 40, className: 'tcx-ntext-sub' }, `第 ${i + 1} 阶段`),
					h('text', { x: 75, y: 60, className: 'tcx-ntext' }, name),
					h('text', { x: 75, y: 78, className: 'tcx-npct' }, `${Math.round(st.pct || 0)}%`),
					h('rect', { x: 10, y: 86, width: 130, height: 5, rx: 2.5, fill: '#ffffff', fillOpacity: 0.08 }),
					h('rect', { x: 10, y: 86, width: Math.max(2, 130 * (st.pct || 0) / 100), height: 5, rx: 2.5, fill: color })))
				if (i < plan.length - 1) {
					const x1 = x + 140, x2 = x + 150
					arrows.push(h('g', { key: 'a' + i },
						h('path', { className: 'tcx-arrow', d: `M ${x1} 50 H ${x2 - 4}` }),
						h('polygon', { className: 'tcx-arrowhead', points: `${x2 - 4},45 ${x2 + 2},50 ${x2 - 4},55` })))
				}
			}
			return h('div', { className: 'tcx-card' },
				h('div', { className: 'tcx-mapwrap' },
					h('svg', { className: 'tcx-map', width: '100%', height: 100, viewBox: `0 0 ${W} 100`, preserveAspectRatio: 'xMinYMid meet' },
						arrows, nodes)),
				h(Legend, null))
		}

		function Overview({ p }) {
			const cur = p.current_stage
			const plan = (p.stage_plan || [])[cur] || {}
			const next = nextStep(p)
			const blocked = (p.tasks || []).find((t) => t.status === 'BLOCKED' && t.task_type !== 'sideline' && t.task_type !== 'indep')
			return h('div', { className: 'tcx-card' },
				h('div', { className: 'tcx-row' },
					h('div', { className: 'tcx-grow' },
						h('div', { className: 'tcx-name' }, p.name),
						h('div', { className: 'tcx-goal' }, '最终目标：' + (p.goal || '（未填写）'))),
					h('div', null,
						h('div', { className: 'tcx-pct' }, `${Math.round(p.overall || 0)}%`),
						h('div', { className: 'tcx-small tcx-dim' }, '整体完成度')),
					h('div', null,
						h(Chip, { status: 'current', text: `当前：第 ${cur + 1} 阶段 · ${plan.name || '—'}` }),
						h('div', { className: 'tcx-small tcx-dim', style: { marginTop: 4 } },
							'最近更新：' + fmtTime(p.updated_at)))),
				h('div', { className: 'tcx-row', style: { marginTop: 8 } },
					h('div', { className: 'tcx-grow' },
						h('div', { className: 'tcx-small tcx-dim' }, '本阶段完成条件'),
						h('div', null, plan.cond || '（未填写）')),
					h('div', { className: 'tcx-grow' },
						h('div', { className: 'tcx-small tcx-dim' }, '当前最重要的下一步'),
						h('div', { className: next.kind === 'blocked' ? 'tcx-err' : null, style: { borderRadius: 8 } }, next.text)),
					blocked
						? h('div', { className: 'tcx-grow' },
							h('div', { className: 'tcx-small tcx-dim' }, '关键阻塞'),
							h('div', { className: 'tcx-err' }, `「${blocked.title}」`, blocked.blocking_reason ? `：${blocked.blocking_reason}` : ''))
						: null))
		}

		function StageDetail({ p, i }) {
			const plan = (p.stage_plan || [])[i] || {}
			const status = stageStatus(p, i)
			const all = (p.tasks || []).filter((t) => t.stage_no === i)
			const main = all.filter((t) => t.task_type !== 'sideline' && t.task_type !== 'indep')
			const side = all.filter((t) => t.task_type === 'sideline' || t.task_type === 'indep')
			return h('div', { className: 'tcx-card' },
				h('div', { className: 'tcx-row' },
					h('div', { className: 'tcx-grow' },
						h('span', { className: 'tcx-name' }, `第 ${i + 1} 阶段 · ${plan.name || '—'}`),
						h(Chip, { status, text: STAGE_STATUS_ZH[status] }),
						h('span', { className: 'tcx-small tcx-dim' }, `　完成度 ${Math.round(plan.pct || 0)}%`)),
					h('div', { className: 'tcx-small tcx-dim' }, '权重 ' + (plan.weight ?? 1))),
				h('div', { className: 'tcx-small tcx-dim', style: { marginTop: 4 } }, '完成条件：' + (plan.cond || '（未填写）')),
				h('div', { style: { marginTop: 8 } },
					h('div', { className: 'tcx-small tcx-dim' }, `主线 / 子任务（${main.length}）`),
					main.length === 0 ? h('div', { className: 'tcx-ok tcx-small' }, '暂无挂接任务') : main.map((t) => h(TaskRow, { key: t.id, t })),
					side.length > 0 ? h(Frag, null,
						h('div', { className: 'tcx-small tcx-dim', style: { marginTop: 8 } }, `支线 / 独立（${side.length}，不计入主线完成度）`),
						side.map((t) => h(TaskRow, { key: t.id, t }))) : null))
		}

		function PendingChanges({ p, busy, onDecide }) {
			const list = (p.changesets || []).filter((c) => c.status === 'needs_confirm')
			if (list.length === 0) return h('div', { className: 'tcx-ok' }, '没有等待确认的变更。')
			return h(Frag, null, list.map((cs) => {
				const d = parseDetail(cs.detail)
				const nc = d.needs_confirm || []
				return h('div', { className: 'tcx-cs', key: cs.id },
					h('div', null,
						h('b', null, CS_KIND_ZH[cs.kind] || cs.kind, ' · ', CS_STATUS_ZH[cs.status] || cs.status),
						h('span', { className: 'tcx-small tcx-dim' }, '　', fmtTime(cs.created_at)),
						h('span', { className: 'tcx-chip tcx-c-unverified', style: { marginLeft: 8 } }, '高风险 · 需人工确认')),
					h('div', { style: { marginTop: 4 } }, cs.summary),
					nc.length > 0 ? h('ul', { className: 'tcx-small tcx-dim' }, nc.map((n, k) => h('li', { key: k }, n.msg || JSON.stringify(n)))) : null,
					h('div', { className: 'btns' },
						h('button', {
							className: 'tcx-btn tcx-btn-sm tcx-btn-acc', disabled: busy,
							onClick: () => { if (window.confirm(`确认接受这个变更？\n\n${cs.summary}\n\n接受后阶段推进立即生效（不可自动撤销，回退需在对话中带原因执行）。`)) onDecide(cs, true) },
						}, '接受'),
						h('button', {
							className: 'tcx-btn tcx-btn-sm tcx-btn-rej', disabled: busy,
							onClick: () => { const r = window.prompt('拒绝这个变更，顺便写个原因（可留空）：', ''); if (r !== null) onDecide(cs, false, r) },
						}, '拒绝')))
			}))
		}

		function History({ p }) {
			const list = (p.changesets || []).slice(0, 12)
			if (list.length === 0) return h('div', { className: 'tcx-ok' }, '还没有变更记录。')
			return list.map((cs, k) => h('div', { className: 'tcx-hist', key: cs.id || k },
				h('span', { className: 'k' }, fmtTime(cs.created_at)),
				h('span', null, (CS_KIND_ZH[cs.kind] || cs.kind),
					h('span', { className: 'tcx-tag' }, CS_STATUS_ZH[cs.status] || cs.status),
					h('span', { className: 'tcx-tag' }, cs.risk === 'high' ? '高风险' : '低风险'),
					'　' + (cs.summary || ''),
					cs.reason ? h('span', { className: 'tcx-dim' }, `　原因：${cs.reason}`) : null)))
		}

		function AllTasks({ p }) {
			const plan = p.stage_plan || []
			const blocks = []
			for (let i = 0; i < plan.length; i++) {
				const ts = (p.tasks || []).filter((t) => t.stage_no === i)
				blocks.push(h(Frag, { key: i },
					h('div', { className: 'tcx-small tcx-dim', style: { marginTop: i === 0 ? 0 : 8 } },
						`第 ${i + 1} 阶段 · ${plan[i].name}（${Math.round(plan[i].pct || 0)}%）`),
					ts.length === 0 ? h('div', { className: 'tcx-ok tcx-small' }, '无任务') : ts.map((t) => h(TaskRow, { key: t.id, t }))))
			}
			return h(Frag, null, blocks)
		}

		// ───────────────────────── 资料页签（数据源：9180 资料库）─────────────────────────
		// 全部按当前 project_id 查询；拿不到就显示空态，绝不编数据。
		// 图片/PDF 用 9180 的 /raw/<id> 绝对地址（<img> 不受同源限制），正文走 host 半代理。
		const NAV_BASE = 'http://127.0.0.1:9180'
		const KIND_ZH = { text: '文本', code: '代码', image: '图片', pdf: 'PDF', binary: '二进制' }
		function fmtSize(n) {
			if (n === null || n === undefined || n === '') return ''
			const v = Number(n)
			if (!isFinite(v)) return ''
			if (v < 1024) return v + ' B'
			if (v < 1048576) return (v / 1024).toFixed(1) + ' KB'
			return (v / 1048576).toFixed(2) + ' MB'
		}
		function shortTime(s) {
			return s ? String(s).replace('T', ' ').slice(0, 16) : '—'
		}

		function DocsTab({ pid, onCount }) {
			const [docs, setDocs] = useState(null)
			const [err, setErr] = useState(null)
			const [view, setView] = useState(null)
			const [viewErr, setViewErr] = useState(null)
			const [busy, setBusy] = useState(false)

			const load = async () => {
				try {
					const r = await api('/api/taskcenter/nav/docs?id=' + encodeURIComponent(pid))
					if (r.ok !== true) throw new Error(r.error || '接口返回异常')
					setDocs(r.documents || [])
					setErr(null)
					if (onCount) onCount((r.documents || []).length)
				} catch (e) {
					setErr(String((e && e.message) || e))
					setDocs((d) => d || [])
				}
			}
			useEffect(() => { setView(null); setViewErr(null); load() /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [pid])

			const openDoc = async (d) => {
				setBusy(true); setViewErr(null)
				try {
					const r = await api('/api/taskcenter/nav/doc-text?doc_id=' + encodeURIComponent(d.document_id))
					setView({ ...r, _doc: d })
				} catch (e) {
					setViewErr('读取失败：' + String((e && e.message) || e))
					setView(null)
				} finally { setBusy(false) }
			}

			if (docs === null) return h('div', { className: 'tcx-small tcx-dim' }, '正在读取资料索引…')
			if (err) {
				return h('div', null,
					h('div', { className: 'tcx-err' }, '资料索引读取失败：', err),
					h('div', { style: { marginTop: 6 } }, h('button', { className: 'tcx-btn tcx-btn-sm', onClick: load }, '重试')))
			}
			if (docs.length === 0) {
				return h('div', { className: 'tcx-empty tcx-dim' },
					'这个项目还没有已发布的资料。',
					h('div', { className: 'tcx-small', style: { marginTop: 6 } },
						'把文件放进 项目导航\\资料清单.json 的发布名单，同步程序会自动上传。'))
			}
			const isImg = (v) => (v._doc && v._doc.kind === 'image')
			return h('div', null,
				h('div', { className: 'tcx-small tcx-dim', style: { marginBottom: 2 } },
					`共 ${docs.length} 份 · 点名称看正文，点 ↗ 在原窗口打开原文件`),
				docs.map((d) => h('div', { className: 'tcx-doc', key: d.document_id },
					h('span', { className: 'tcx-chip tcx-c-pending', style: { fontSize: 11 } },
						KIND_ZH[d.kind] || d.kind || '?'),
					h('span', { className: 'nm', title: d.path || d.name, onClick: () => openDoc(d) },
						d.name || d.document_id),
					h('span', { className: 'mt' }, 'v' + (d.version || 1)),
					h('span', { className: 'mt' }, d.category || ''),
					h('span', { className: 'mt' }, fmtSize(d.size)),
					h('span', { className: 'mt' }, shortTime(d.updated_at)),
					h('button', {
						className: 'tcx-btn tcx-btn-sm',
						title: '在浏览器打开原文件',
						onClick: () => window.open(NAV_BASE + (d.raw_url || d.download_url), '_blank', 'noopener'),
					}, '↗'),
					(d.download_url ? h('a', {
						className: 'tcx-small',
						style: { color: 'inherit' },
						href: NAV_BASE + d.download_url,
						title: '下载原文件',
					}, '⭳') : null))),
				viewErr ? h('div', { className: 'tcx-err', style: { marginTop: 6 } }, viewErr) : null,
				busy ? h('div', { className: 'tcx-small tcx-dim', style: { marginTop: 6 } }, '正在读取…') : null,
				view ? h('div', { style: { marginTop: 8 } },
					h('div', { className: 'tcx-row' },
						h('b', null, view.name || view._doc.name || ''),
						h('span', { className: 'tcx-small tcx-dim' },
							`v${view.version || view._doc.version || 1}` + (view.truncated ? ' · 已截断（超过 200KB，下载看全文）' : '')),
						h('div', { className: 'tcx-grow' }),
						h('button', { className: 'tcx-btn tcx-btn-sm', onClick: () => setView(null) }, '收起')),
					view.readable
						? h('div', { className: 'tcx-pre' }, view.text || '（空文件）')
						: h('div', null,
							isImg(view)
								? h('img', { className: 'tcx-img', src: NAV_BASE + (view.raw_url || view._doc.raw_url), alt: view.name || '' })
								: h('div', { className: 'tcx-small tcx-dim', style: { marginTop: 6 } },
									view.note || '该资料没有可读正文（图片/二进制），请打开原文件。'),
							h('div', { style: { marginTop: 6 } },
								h('a', { className: 'tcx-btn tcx-btn-sm', href: NAV_BASE + (view.download_url || view._doc.download_url), style: { textDecoration: 'none', color: 'inherit' } }, '下载原文件'))))
					: null
			)
		}

		// ───────────────────────── 暂缓池（主线保护器 · 观察模式）─────────────────────────
		function GuardTab({ pid, onCount }) {
			const [data, setData] = useState(null)
			const [err, setErr] = useState(null)
			const [busy, setBusy] = useState(false)
			const [msg, setMsg] = useState(null)
			const [onlyPending, setOnlyPending] = useState(true)

			const load = async () => {
				try {
					const r = await api('/api/taskcenter/nav/guard?id=' + encodeURIComponent(pid))
					if (r.ok !== true) throw new Error(r.error || '接口返回异常')
					setData(r); setErr(null)
					if (onCount) onCount(r.count || 0)
				} catch (e) {
					setErr(String((e && e.message) || e)); setData((d) => d || { cards: [] })
				}
			}
			useEffect(() => { load() /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [pid])

			const doApprove = async (c) => {
				setBusy(true); setMsg(null)
				try {
					const r = await api('/api/taskcenter/nav/guard/approve', { node_id: c.node_id, note: '插件内人工放行' })
					setMsg(r.ok ? `已放行「${c.title || c.node_id}」（已写入数据库并记录事件）` : ('放行失败：' + (r.error || '')))
					await load()
				} catch (e) {
					setMsg('放行失败：' + String((e && e.message) || e))
				} finally { setBusy(false) }
			}

			if (data === null) return h('div', { className: 'tcx-small tcx-dim' }, '正在读取评估卡…')
			if (err) {
				return h('div', null,
					h('div', { className: 'tcx-err' }, '评估卡读取失败：', err),
					h('div', { style: { marginTop: 6 } }, h('button', { className: 'tcx-btn tcx-btn-sm', onClick: load }, '重试')))
			}
			const cards = data.cards || []
			const shown = onlyPending ? cards.filter((c) => !c.approved) : cards
			const dist = data.distribution || {}
			return h('div', null,
				h('div', { className: 'tcx-ok tcx-small', style: { marginBottom: 4 } },
					(data.mode_note || '观察模式：只分类记录，不自动阻止任务执行')),
				h('div', { className: 'tcx-row tcx-small tcx-dim', style: { marginBottom: 4 } },
					h('span', null, `共 ${data.count || 0} 张`),
					Object.keys(dist).sort().map((k) => h('span', { key: k },
						`· ${k} 类 ${dist[k]}`))),
				h('div', { className: 'tcx-row', style: { marginBottom: 4 } },
					h('button', {
						className: 'tcx-selectbtn' + (onlyPending ? ' on' : ''),
						onClick: () => setOnlyPending(true),
					}, `待人工（${cards.filter((c) => !c.approved).length}）`),
					h('button', {
						className: 'tcx-selectbtn' + (!onlyPending ? ' on' : ''),
						onClick: () => setOnlyPending(false),
					}, `全部（${cards.length}）`),
					h('div', { className: 'tcx-grow' }),
					h('button', { className: 'tcx-btn tcx-btn-sm', onClick: load, disabled: busy }, '刷新')),
				msg ? h('div', { className: 'tcx-small', style: { marginBottom: 4 } }, msg) : null,
				shown.length === 0
					? h('div', { className: 'tcx-dim tcx-small', style: { padding: '10px 0' } },
						onlyPending ? '没有待人工的评估卡（全部已放行或未分类）。' : '这个项目还没有评估卡。')
					: shown.map((c) => h('div', { className: 'tcx-gcard', key: c.node_id },
						h('div', { className: 'tcx-ghead' },
							h('span', { className: 'tcx-chip tcx-g' + (c.guard_class || 'C'), style: { fontSize: 11 } },
								(c.guard_class || '?') + ' · ' + (c.class_name || '')),
							h('b', { style: { fontSize: 12.5 } }, c.title || c.node_id),
							c.approved
								? h('span', { className: 'tcx-chip tcx-c-done', style: { fontSize: 11 } }, '已放行')
								: h('span', { className: 'tcx-chip tcx-c-unverified', style: { fontSize: 11 } }, c.decision || '暂缓'),
							h('div', { className: 'tcx-grow' }),
							c.approved ? null : h('button', {
								className: 'tcx-btn tcx-btn-sm tcx-btn-acc',
								disabled: busy,
								onClick: () => doApprove(c),
							}, '人工放行')),
						c.reason ? h('div', { className: 'tcx-small tcx-dim', style: { marginTop: 4 } }, c.reason) : null,
						h('div', { className: 'tcx-small tcx-dim', style: { marginTop: 3 } },
							[
								c.goal_link ? `目标关联：${c.goal_link}` : '',
								c.milestone ? `里程碑：${c.milestone}` : '',
								(c.cost_low || c.cost_high) ? `预计 ${Math.round(c.cost_low || 0)}–${Math.round(c.cost_high || 0)} 分钟` : '',
								c.decided_by ? `决定人：${c.decided_by}` : '',
							].filter(Boolean).join(' · '))))
			)
		}

		// ───────────────────────── 同步状态条（最近成功 / 失败 / 手动刷新）─────────────────────────
		function SyncBar({ pid }) {
			const [s, setS] = useState(null)
			const [err, setErr] = useState(null)
			const load = async () => {
				try {
					const r = await api('/api/taskcenter/nav/sync-state?id=' + encodeURIComponent(pid))
					setS(r); setErr(null)
				} catch (e) { setErr(String((e && e.message) || e)) }
			}
			useEffect(() => { load() /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [pid])
			if (err) {
				return h('div', { className: 'tcx-syncbar' },
					h('span', null, '⚠ 同步状态读取失败：' + err),
					h('button', { className: 'tcx-btn tcx-btn-sm', onClick: load }, '重试'))
			}
			if (!s) return h('div', { className: 'tcx-syncbar' }, '同步状态读取中…')
			const pj = s.project || {}
			const recent = s.recent || []
			const last = recent.filter((r) => r.ok)[0] || null
			const lastFail = recent.filter((r) => !r.ok)[0] || null
			return h('div', { className: 'tcx-syncbar' },
				h('span', null,
					`同步 ${pj.sync_state === 'ok' ? '✓ 正常' : '⚠ ' + (pj.sync_state || '未知')}` +
					` · 已发 r${pj.last_synced_revision || 0} / 本地 r${pj.revision || 0}`),
				last
					? h('span', null, `最近成功 ${shortTime(last.created_at)}${last.duration_ms ? `（${last.duration_ms}ms）` : ''}`)
					: h('span', null, '尚无成功记录'),
				lastFail
					? h('span', { style: { color: '#fbbf24' } },
						`最近失败 ${shortTime(lastFail.created_at)} ${lastFail.error || ''}`)
					: null,
				h('button', { className: 'tcx-btn tcx-btn-sm', onClick: load }, '刷新'))
		}

		// ───────────────────────── 对话级导航头（任务书§5E 多对话隔离） ─────────────────────────
		// 数据源：9180 的 /api/nav/session —— 走 session_bind 表，不是 projects.session_id 单值。
		// 未绑定时只「列候选 + 让人点一次」，绝不按标题/关键词自动匹配（任务书明令）。
		function NavHeader({ nav, navErr, busy, onBind, sid }) {
			if (!nav && navErr) {
				return h('div', { className: 'tcx-stale' },
					`⚠ 项目导航服务（9180）不可达：${navErr} —— 下方进度来自任务图谱 9134，可能不含最新绑定`)
			}
			if (!nav) return h('div', { className: 'tcx-small tcx-dim' }, '正在读取本对话的项目绑定…')
			if (nav.ok) {
				const p = nav.project || {}
				// 主界面只留「哪个项目」；pid / 版本号 / 修订 / 会话 ID / 绑定来源全部收进折叠。
				// 目标与进度由下面的 Overview 统一显示，这里不重复。
				return h('div', { className: 'tcx-navbox' },
					h('div', null,
						h('span', { className: 'tcx-chip tcx-c-current' }, '本对话项目'),
						h('span', { className: 'tcx-navname' }, p.name || p.id || '（未命名）')),
					h('details', { className: 'tcx-details tcx-navmeta' },
						h('summary', null, '技术信息'),
						h('div', { className: 'body tcx-small tcx-dim' },
							`项目 ${p.id} · 目标 ${p.goal_version || '—'} · 路线图 ${p.roadmap_version || '—'}` +
							` · 修订 r${p.revision || 0} · 整体 ${Math.round(p.overall || 0)}%` +
							(nav.batch ? ` · 批次 ${nav.batch}` : ''),
							h('div', null,
								'会话 ' + String(nav.session_id || sid || '').slice(0, 24) + '…' +
								(nav.bound_by ? ` · 绑定来源 ${nav.bound_by}` : '')))))
			}
			const cands = nav.candidates || []
			return h('div', { className: 'tcx-navbox' },
				h('div', { className: 'tcx-warn' },
					'⚠ 这个对话还没有绑定项目。选一个即可（只保存一次，之后不会自动改绑）'),
				cands.length === 0
					? h('div', { className: 'tcx-small tcx-dim', style: { marginTop: 4 } },
						'本机还没有可用项目。下面可以直接导入一个目标、建新项目。')
					: h('div', { className: 'tcx-navbind' },
						cands.slice(0, 8).map((c) => h('button', {
							key: c.id,
							className: 'tcx-selectbtn',
							disabled: !!busy,
							title: (c.goal || '').slice(0, 120),
							onClick: () => onBind(c.id),
						}, c.name))),
				// 未绑定时也给导入入口：新对话建项目 / 导入目标不必先去找一个已有项目
				h(ImportWizard, { pid: '', sid }))
		}

		// ───────────── 地址卡：每个对话绑的项目不同 → 地址也不同，直接复制即用 ─────────────
		// 用户诉求：「对话里的 FLOW 地址每个都不一样，还得自己去翻，太麻烦」。
		// 这里把本对话该项目的全部地址 + 两个落盘目录一并摆出来，一键复制。
		function fallbackCopy(t) {
			try {
				const ta = document.createElement('textarea')
				ta.value = t
				ta.style.position = 'fixed'
				ta.style.opacity = '0'
				document.body.appendChild(ta)
				ta.select()
				document.execCommand('copy')
				document.body.removeChild(ta)
				return true
			} catch { return false }
		}
		function copyText(t) {
			try {
				if (navigator.clipboard && navigator.clipboard.writeText) {
					navigator.clipboard.writeText(t).catch(() => fallbackCopy(t))
					return true
				}
			} catch { /* 无 clipboard API 时走兜底 */ }
			return fallbackCopy(t)
		}

		function AddrRow({ label, val, hint }) {
			const [ok, setOk] = useState(false)
			if (!val) return null
			return h('div', { className: 'tcx-addr' },
				h('div', { className: 'tcx-addr-k' }, label),
				h('div', { className: 'tcx-addr-v' },
					h('code', { title: val }, val),
					h('button', {
						className: 'tcx-btn tcx-btn-sm',
						title: hint || '复制到剪贴板',
						onClick: () => {
							const r = copyText(val)
							setOk(r)
							window.setTimeout(() => setOk(false), 1200)
						},
					}, ok ? '✓' : '复制')))
		}

		function AddrCard({ nav, p }) {
			const a = (nav && nav.addresses) || {}
			const pid = (p && p.id) || ''
			// FLOW 大图的两个地址已由 FlowLaunch 单独给出，这里不再重复，只列其余地址与落盘位置。
			if (!pid || !(a.portal_public || a.portal_local || a.docs_local || a.folder_path)) return null
			return h('div', { className: 'tcx-addrs' },
				h('div', { className: 'tcx-addrs-h' },
					h('b', null, '其他地址与落盘位置'),
					h('span', null, `· ${pid} 专用`)),
				h(AddrRow, { label: '项目门户', val: a.portal_public || a.portal_local }),
				h(AddrRow, { label: '资料索引', val: a.docs_local, hint: '该项目全部已发布资料的 JSON 索引' }),
				h(AddrRow, { label: '项目文件夹', val: a.folder_path, hint: '整个项目所在目录' }),
				h(AddrRow, { label: '文件保存', val: a.files_path, hint: '产物/报告落盘位置' }))
		}

		// ───────────────────── FLOW 大图唯一入口（任务书§二：只给链接，不塞缩略图）─────────────────────
		// 设计约束（用户原话）：「用户不要小缩略图，也不要把完整地图塞进狭窄的插件窗口」。
		// 所以这里不做任何图形预览，只给一个按钮 + 一行真正可复制的完整 URL。
		// URL 由后端 project_addresses() 依「会话绑定 → 项目」算出来，前端不拼、不猜、不硬编码 pid。
		function FlowLaunch({ nav, p }) {
			const a = (nav && nav.addresses) || {}
			const pid = (p && p.id) || ''
			const url = a.flow_local || ''
			const pub = a.flow_public || ''
			const [ok, setOk] = useState('')
			if (!pid || !url) return null
			const flash = (tag) => { setOk(tag); window.setTimeout(() => setOk(''), 1400) }
			const copy = (v, tag) => { flash(copyText(v) ? tag : '失败') }
			// DSH 面板在 iframe 里时，用父窗口开新页；否则直接开。
			const openFlow = () => {
				try {
					const w = (window.parent && window.parent !== window) ? window.parent : window
					w.open(url, '_blank', 'noopener,noreferrer')
				} catch { window.open(url, '_blank', 'noopener,noreferrer') }
			}
			return h('div', { className: 'tcx-flowlaunch' },
				h('div', { className: 'tcx-fl-row' },
					h('button', {
						className: 'tcx-btn tcx-btn-acc tcx-fl-open',
						onClick: openFlow,
						title: '在浏览器中打开完整 FLOW 大图（可缩放、平移、点节点看阶段详情）',
					}, '⤢ 打开 FLOW 大图'),
					h('button', {
						className: 'tcx-btn tcx-btn-sm',
						onClick: () => copy(url, '本机'),
						title: '复制本机地址',
					}, ok === '本机' ? '✓ 已复制' : ok === '失败' ? '复制失败' : '复制链接'),
					pub
						? h('button', {
							className: 'tcx-btn tcx-btn-sm',
							onClick: () => copy(pub, '公网'),
							title: pub,
						}, ok === '公网' ? '✓ 已复制' : '复制公网版')
						: null),
				h('div', { className: 'tcx-fl-urlbox' },
					h('code', { className: 'tcx-fl-url', title: url }, url)),
				h('div', { className: 'tcx-small tcx-dim tcx-fl-note' },
					`本对话专用（${pid}）· 换对话 → 换地址，无需手找`))
		}

		// ───────────── 目标导入向导（A5 / B4）─────────────
		// 用户诉求：「新对话没有导入目标、导入进度、建新项目的入口」。
		// 流程严格三步：填/贴 → 预览（只算不写）→ 确认写入。
		// 预览会返回 preview_token，写入必须带同一个 token；内容改过就 400 拒绝。
		function ImportWizard({ pid, sid, onDone }) {
			const [open, setOpen] = useState(false)
			const [text, setText] = useState('')
			const [create, setCreate] = useState(false)
			const [prev, setPrev] = useState(null)
			const [busy, setBusy] = useState(false)
			const [err, setErr] = useState(null)
			const [done, setDone] = useState(null)

			const reset = () => { setPrev(null); setErr(null); setDone(null) }

			const doPreview = async () => {
				setBusy(true); setErr(null); setDone(null)
				try {
					const r = await api('/api/taskcenter/nav/import-preview',
						{ sid: sid || '', project_id: create ? '' : (pid || ''), text })
					setPrev(r)
				} catch (e) { setErr(String((e && e.message) || e)); setPrev(null) }
				finally { setBusy(false) }
			}
			const doApply = async () => {
				if (!prev || !prev.preview_token) return
				setBusy(true); setErr(null)
				try {
					const r = await api('/api/taskcenter/nav/import-apply',
						{ sid: sid || '', project_id: create ? '' : (pid || ''), text, create, preview_token: prev.preview_token })
					if (r.log_warning) setErr('⚠ 已写入，但日志没落盘：' + r.log_warning)
					setDone(r)
					setPrev(null)
					setText('')
					if (onDone) await onDone(r)
				} catch (e) {
					setErr('写入被拒：' + String((e && e.message) || e) + '（内容可能在预览后被改动，请重新预览）')
				} finally { setBusy(false) }
			}

			const parsed = prev && prev.parsed ? prev.parsed : null
			const diff = prev && prev.diff ? prev.diff : null

			return h('details', {
				className: 'tcx-details',
				open: open ? true : undefined,
				onToggle: (e) => setOpen(!!(e && e.target && e.target.open)),
			},
				h('summary', null, '目标 / 新建项目 / 途经点'),
				h('div', { className: 'body' },
					h('div', { className: 'tcx-small tcx-dim', style: { marginBottom: 6 } },
						'粘贴「最终目标 / 成功标准 / 禁止范围」，再起一行「阶段：」逐行写阶段（可写成「名字 | 完成条件 | 权重」）。先预览，确认后才写入。'),
					// 途经点：任务书§二要求有入口，但后端目前只有「整条路线重写」，没有单点挂载接口。
					// 如实标注现状，不放一个点了没用的假按钮。
					h('div', { className: 'tcx-warn', style: { marginBottom: 6, fontSize: 11.5 } },
						'⚠ 单独「添加途经点」需要挂载接口，后端本批尚未提供（下一批接入）。当前可在上面的阶段列表里插入一行来改路线，但会整体升版本。'),
					h('textarea', {
						value: text,
						placeholder: '最终目标：……\n成功标准：……\n禁止范围：……\n\n阶段：\n1. 第一阶段 | 完成条件 | 20\n2. 第二阶段 | 完成条件 | 30',
						rows: 9,
						style: { width: '100%', boxSizing: 'border-box', fontFamily: 'inherit', fontSize: 12, lineHeight: 1.5 },
						onChange: (e) => { setText(e.target.value); reset() },
					}),
					h('label', { className: 'tcx-small', style: { display: 'block', margin: '6px 0' } },
						h('input', { type: 'checkbox', checked: create, onChange: (e) => { setCreate(e.target.checked); reset() } }),
						' 作为**新项目**创建（不勾选 = 写入当前这个项目的目标/路线图）'),
					h('div', { className: 'tcx-row' },
						h('button', { className: 'tcx-btn tcx-btn-sm', disabled: busy || !text.trim(), onClick: doPreview },
							busy ? '处理中…' : '① 预览（不写库）'),
						prev ? h('button', { className: 'tcx-btn tcx-btn-sm', disabled: busy, onClick: doApply },
							create ? '② 确认创建项目' : '② 确认写入（会升版本）') : null,
						prev ? h('button', { className: 'tcx-btn tcx-btn-sm', disabled: busy, onClick: reset }, '重填') : null),
					err ? h('div', { className: 'tcx-err', style: { marginTop: 6 } }, err) : null,
					done ? h('div', { className: 'tcx-ok', style: { marginTop: 6 } },
						done.created
							? `✓ 已创建项目 ${done.project_id}（${done.name}）· ${done.stages} 个阶段，进度全部 0（不预填）`
							: `✓ 已写入 ${done.project_id} · 修订 r${done.revision} · 目标 ${done.goal_version} / 路线 ${done.roadmap_version}`) : null,
					parsed ? h('div', { className: 'tcx-card', style: { marginTop: 8, padding: 8 } },
						h('div', { className: 'tcx-small' },
							h('b', null, '预览结果'), ' · 不写库 · 令牌 ',
							h('code', null, prev.preview_token || '')),
						h('div', { className: 'tcx-small', style: { marginTop: 4 } },
							`名称：${parsed.name || '（未命名，将取目标前 24 字）'}`),
						h('div', { className: 'tcx-small' }, `目标：${(parsed.goal || '（空）').slice(0, 160)}`),
						parsed.success_criteria ? h('div', { className: 'tcx-small' }, `成功标准：${parsed.success_criteria.slice(0, 120)}`) : null,
						parsed.forbidden_scope ? h('div', { className: 'tcx-small' }, `禁止范围：${parsed.forbidden_scope.slice(0, 120)}`) : null,
						h('div', { className: 'tcx-small', style: { marginTop: 4 } },
							h('b', null, `阶段 ${parsed.stages.length} 个`),
							parsed.stages.length ? h('ul', { style: { margin: '2px 0 0 16px', padding: 0 } },
								parsed.stages.map((s, i) => h('li', { key: i, className: 'tcx-small' },
									`${i + 1}. ${s.name}${s.cond ? ' · ' + s.cond.slice(0, 50) : ''} · 权重 ${s.weight}`))) : null),
						(parsed.warnings || []).length ? h('div', { className: 'tcx-warn', style: { marginTop: 4 } },
							h('b', null, '解析提示：'),
							h('ul', { style: { margin: '2px 0 0 16px', padding: 0 } },
								parsed.warnings.map((w, i) => h('li', { key: i, className: 'tcx-small' }, w)))) : null,
						diff && diff.current ? h('div', { className: 'tcx-small', style: { marginTop: 6 } },
							h('b', null, '将覆盖的比较：'),
							` 现有「${diff.current.name}」目标 ${diff.current.stages} 个阶段`,
							diff.current.goal_version ? ` · 目标 ${diff.current.goal_version} → 新版本` : '',
							diff.current.roadmap_version ? ` · 路线 ${diff.current.roadmap_version} → 新版本` : '',
							` · 修订 r${diff.current.revision} → r${diff.revision_after}`,
							h('div', { className: 'tcx-dim' }, '旧目标/旧路线会整份存进 project_versions，不会被删。')) : null,
						diff && diff.mode ? h('div', { className: 'tcx-small tcx-warn', style: { marginTop: 6 } }, diff.note || '') : null)
						: null))
		}

		// ───────────── 操作日志（B1–B3）─────────────
		// 四态严格分开：ok / fail / skip(未执行) / unverifiable(无法验证)。
		// 不显示"成功"的事情如果只是"没跑"，这里会明确写成 skip。
		function LogTab({ pid, sid, onCount }) {
			const [rows, setRows] = useState(null)
			const [err, setErr] = useState(null)
			const [rf, setRf] = useState('')
			const [af, setAf] = useState('')
			const [reload, setReload] = useState(0)

			useEffect(() => {
				let stop = false
				;(async () => {
					try {
						const qs = new URLSearchParams({ limit: '120' })
						if (pid) qs.set('id', pid)
						if (sid) qs.set('sid', sid)
						if (rf) qs.set('result', rf)
						if (af) qs.set('action', af)
						const r = await api('/api/taskcenter/nav/logs?' + qs.toString())
						if (stop) return
						setRows(r)
						if (onCount && r && typeof r.total === 'number') onCount(r.total)
					} catch (e) { if (!stop) setErr(String((e && e.message) || e)) }
				})()
				return () => { stop = true }
			}, [pid, sid, rf, af, reload])

			const badge = (res) => {
				const map = { ok: ['tcx-c-current', '成功'], fail: ['tcx-c-pending', '失败'], skip: ['', '未执行'], unverifiable: ['', '无法验证'] }
				const [cls, txt] = map[res] || ['', res]
				return h('span', { className: 'tcx-chip ' + cls, title: res }, txt)
			}

			if (err) return h('div', { className: 'tcx-err' }, '日志读取失败：' + err)
			if (!rows) return h('div', { className: 'tcx-dim tcx-small' }, '正在读取操作日志…')

			const by = rows.by_result || {}
			return h('div', null,
				h('div', { className: 'tcx-small tcx-dim', style: { marginBottom: 6 } },
					`共 ${rows.total} 条日志 · `,
					`成功 ${by.ok || 0} · 失败 ${by.fail || 0} · 未执行 ${by.skip || 0} · 无法验证 ${by.unverifiable || 0}`),
				h('div', { className: 'tcx-row', style: { marginBottom: 6 } },
					h('select', {
						value: rf, style: { fontSize: 12 },
						onChange: (e) => setRf(e.target.value),
					},
						h('option', { value: '' }, '全部结果'),
						h('option', { value: 'ok' }, '成功'),
						h('option', { value: 'fail' }, '失败'),
						h('option', { value: 'skip' }, '未执行'),
						h('option', { value: 'unverifiable' }, '无法验证')),
					h('input', {
						value: af, placeholder: '按动作筛（如 import. / plugin.）', style: { fontSize: 12, flex: 1, minWidth: 120 },
						onChange: (e) => setAf(e.target.value),
					}),
					h('button', { className: 'tcx-btn tcx-btn-sm', onClick: () => setReload((x) => x + 1) }, '刷新')),
				rows.rows.length === 0
					? h('div', { className: 'tcx-small tcx-dim' }, '还没有日志。插件打开、绑定、导入、FLOW 请求都会记一条。')
					: h('div', null, rows.rows.map((r) => h('div', {
						key: r.event_id,
						className: 'tcx-card',
						style: { marginBottom: 4, padding: '6px 8px' },
					},
						h('div', { className: 'tcx-small' },
							badge(r.result),
							h('b', { style: { marginLeft: 6 } }, r.action),
							r.duration_ms != null ? h('span', { className: 'tcx-dim' }, ` · ${r.duration_ms}ms`) : null,
							r.error_code ? h('span', { className: 'tcx-warn' }, ` · ${r.error_code}`) : null),
						h('div', { className: 'tcx-small tcx-dim', style: { marginTop: 2 } },
							(r.ts || '').replace('T', ' '),
							r.project_id ? ` · ${r.project_id}` : '',
							r.session_id ? ` · ${String(r.session_id).slice(0, 22)}` : ''),
						r.detail ? h('div', { className: 'tcx-small tcx-dim', style: { marginTop: 2, wordBreak: 'break-all' } },
							String(r.detail).slice(0, 200)) : null)))) 
		}

		// ───────────── 提示词链路（B6）─────────────
		// 「生成 → 复制 → 标记已发」三步各自留痕，才能回答"提示词到底发出去没有"。
		// 明确写清：标记已发只能证明我方已交付，不能证明 DSH 已接收执行。
		/* ── 项目入口卡（任务令 §四）─────────────────────────────────────────────
		   只做两件事：新项目初始化 INIT / 继续已有项目 CONTINUE。
		   绑定状态一律来自 9180 的 session_bind（/api/nav/session?sid=…），
		   不读插件全局变量 —— 换对话就自动换成那个对话的绑定。 */
		const ENTRY_BOX = { border: '1px solid rgba(127,127,127,.35)', borderRadius: 6, padding: '8px 10px', marginBottom: 8 }
		const ENTRY_INPUT = { width: '100%', boxSizing: 'border-box', margin: '4px 0', padding: '4px 6px', fontSize: 12 }
		function ProjectEntry({ nav, navErr, sid, projects, onBind, onRefresh }) {
			const [entry, setEntry] = useState(null)
			const [name, setName] = useState('')
			const [domain, setDomain] = useState('')
			const [confirmed, setConfirmed] = useState(false)
			const [pmsg, setPmsg] = useState(null)
			const [busyP, setBusyP] = useState(false)
			const pj = nav && nav.ok === true && nav.project ? nav.project : null
			const pid = pj && pj.id ? pj.id : ''
			const state = navErr ? '读取失败' : (!nav ? '正在读取' : (nav.ok !== true ? '读取失败' : (pid ? '已绑定' : '未绑定')))
			const send = async (mode) => {
				if (!sid) { setPmsg({ ok: false, text: '未取到当前对话 ID，无法生成提示词' }); return }
				setBusyP(true)
				try {
					const qs = mode === 'INIT'
						? '?mode=INIT&name=' + encodeURIComponent(name || '') + '&domain=' + encodeURIComponent(domain || '') + '&goal_confirmed=' + (confirmed ? 'true' : 'false')
						: '?mode=CONTINUE&id=' + encodeURIComponent(pid)
					const r = await api('/api/taskcenter/nav/handoff' + qs)
					const text = (r && (r.prompt || r.text || r.body)) || ''
					if (!text) throw new Error('接口没返回提示词正文')
					const res = injectPromptIntoComposer(sid, text)
					try { await api('/api/taskcenter/nav/prompt/sent', { id: pid || '', sid, how: res.ok ? 'composer' : res.via }) } catch { /* 日志失败不影响结果 */ }
					setPmsg(res.ok
						? { ok: true, text: '已写入本对话输入框 ' + text.length + ' 字 —— 没有替你发送，按回车才发出。' }
						: { ok: false, text: '宿主未提供写入接口（' + (res.error || res.via) + '）；提示词已复制到剪贴板，请手动粘贴发送。' })
				} catch (e) {
					setPmsg({ ok: false, text: '生成失败：' + _msg(e) })
				} finally { setBusyP(false) }
			}
			return h('div', { style: ENTRY_BOX },
				h('div', { className: 'tcx-row' },
					h('span', { className: 'tcx-chip ' + (pid ? 'tcx-c-current' : 'tcx-c-pending') }, state),
					h('span', { className: 'tcx-small tcx-dim' },
						'对话 ' + (sid ? String(sid).slice(0, 20) + '…' : '（未取到）'))),
				pj
					? h('div', { style: { marginTop: 4 } },
						h('div', { style: { fontSize: 13, fontWeight: 600 } }, pj.name || '(未命名项目)'),
						h('div', { className: 'tcx-small tcx-dim' }, 'project_id ' + pid),
						h('div', { className: 'tcx-small tcx-dim' },
							'阶段 ' + (pj.current_stage != null ? pj.current_stage : '—') +
							' · 完成度 ' + (pj.overall != null ? pj.overall : '—') +
							(pj.revision != null ? ' · revision ' + pj.revision : '') +
							(pj.is_stale === true ? ' · ⚠ 公网陈旧' : '')),
						h('div', { className: 'tcx-small tcx-dim' }, '更新 ' + (pj.updated_at || '—')),
						h('div', { className: 'tcx-row', style: { marginTop: 6 } },
							h('button', { className: 'tcx-btn tcx-btn-sm', disabled: busyP, onClick: () => send('CONTINUE') }, busyP ? '生成中…' : '▶ 继续推进'),
							h('button', { className: 'tcx-btn tcx-btn-sm', onClick: () => { setEntry(entry === 'pick' ? null : 'pick'); setPmsg(null) } }, '切换项目')))
					: h('div', { style: { marginTop: 4 } },
						h('div', { className: 'tcx-small tcx-dim', style: { marginBottom: 6 } }, '当前对话未启用项目监督。'),
						h('div', { className: 'tcx-row' },
							h('button', { className: 'tcx-btn tcx-btn-sm', onClick: () => { setEntry(entry === 'init' ? null : 'init'); setPmsg(null) } }, '🆕 新项目初始化 INIT'),
							h('button', { className: 'tcx-btn tcx-btn-sm', onClick: () => { setEntry(entry === 'pick' ? null : 'pick'); setPmsg(null) } }, '📂 继续已有项目 CONTINUE'))),
				entry === 'init'
					? h('div', { style: { marginTop: 6 } },
						h('div', { className: 'tcx-small tcx-dim' }, '读本对话里的项目启动任务令；没有完整任务令就不建档、不猜目标。'),
						h('input', { style: ENTRY_INPUT, placeholder: 'PROJECT_NAME（可空，留给任务令）', value: name, onChange: (e) => setName(e.target.value) }),
						h('input', { style: ENTRY_INPUT, placeholder: 'PROJECT_DOMAIN（可空）', value: domain, onChange: (e) => setDomain(e.target.value) }),
						h('label', { className: 'tcx-small' },
							h('input', { type: 'checkbox', checked: confirmed, onChange: (e) => setConfirmed(e.target.checked) }), ' 主人已确认目标'),
						h('div', { className: 'tcx-row', style: { marginTop: 4 } },
							h('button', { className: 'tcx-btn tcx-btn-sm', disabled: busyP, onClick: () => send('INIT') }, busyP ? '生成中…' : '生成并写入输入框')),
						(nav && nav.same_name_projects && nav.same_name_projects.length)
							? h('div', { className: 'tcx-warn', style: { marginTop: 4 } }, '⚠ 已有同名项目：' + nav.same_name_projects.join('、') + '（只提示，不自动合并）')
							: null)
					: null,
				entry === 'pick'
					? h('div', { style: { marginTop: 6 } },
						(projects || []).length === 0
							? h('div', { className: 'tcx-small tcx-dim' }, '任务图谱里还没有项目。')
							: h('div', { className: 'tcx-row' }, (projects || []).map((x) => h('button', {
								key: x.id,
								className: 'tcx-selectbtn' + (x.id === pid ? ' on' : ''),
								onClick: () => { onBind(x.id); setEntry(null) },
							}, x.name))))
					: null,
				pmsg ? h('div', { className: pmsg.ok ? 'tcx-ok tcx-small' : 'tcx-stale', style: { marginTop: 6 } }, pmsg.text) : null,
				h('div', { className: 'tcx-row', style: { marginTop: 6 } },
					h('div', { className: 'tcx-grow' }),
					h('button', { className: 'tcx-btn tcx-btn-sm', onClick: onRefresh }, '刷新')))
		}
		function PromptBox({ pid, sid }) {
			const [info, setInfo] = useState(null)
			const [err, setErr] = useState(null)
			const [sent, setSent] = useState(null)
			const [busy, setBusy] = useState(false)

			const load = async () => {
				try {
					const r = await api('/api/taskcenter/nav/prompt?id=' + encodeURIComponent(pid))
					setInfo(r); setErr(null)
				} catch (e) { setErr(String((e && e.message) || e)) }
			}
			const doCopy = async () => {
				if (!info || !info.text) return
				const ok = await copyText(info.text)
				if (!ok) { setSent('复制失败，请手动选择全文复制'); return }
				setBusy(true)
				try {
					const r = await api('/api/taskcenter/nav/prompt/sent', { id: pid, sid: sid || '', how: 'clipboard' })
					setSent(r.marked ? `已复制并把「已交付」记进日志（${r.prompt_batch || ''}）` : '已复制，但日志没落盘')
				} catch (e) { setSent('已复制，但记录失败：' + String((e && e.message) || e)) }
				finally { setBusy(false) }
			}

			if (err) return h('div', { className: 'tcx-small tcx-err' }, '提示词读取失败：' + err)
			return h('div', { className: 'tcx-card', style: { marginTop: 6, padding: 8 } },
				h('div', { className: 'tcx-small' },
					h('b', null, '下一批提示词'),
					info ? h('span', { className: 'tcx-dim' },
						` · 依据 r${info.revision} · 目标 ${info.goal_version} / 路线 ${info.roadmap_version} · ${(info.text || '').length} 字`) : ' · 未加载'),
				h('div', { className: 'tcx-row', style: { marginTop: 4 } },
					h('button', { className: 'tcx-btn tcx-btn-sm', onClick: load }, '读取'),
					h('button', { className: 'tcx-btn tcx-btn-sm', disabled: busy || !info, onClick: doCopy }, '复制全文并记为已交付')),
				sent ? h('div', { className: 'tcx-small tcx-ok', style: { marginTop: 4 } }, sent) : null,
				h('div', { className: 'tcx-small tcx-dim', style: { marginTop: 4 } },
					'「已交付」只证明这份提示词从本系统发出去了；DSH 是否真收到并执行，需要在对话里看它的实际回复，本系统不代它声明。'))
		}

		// ───────────────────────── 面板根组件（悬浮窗形态） ─────────────────────────
		function MiniStages({ p }) {
			const plan = p.stage_plan || []
			return h('div', { className: 'tcx-mini' }, plan.map((s, i) => h('div', {
				key: i,
				className: 'tcx-mini-cell' + (i === p.current_stage ? ' cur' : '') + ((s.pct || 0) >= 100 ? ' full' : ''),
				title: `第 ${i + 1} 阶段 · ${s.name}：${Math.round(s.pct || 0)}%`,
			}, String(i + 1))))
		}

		function TaskCenterPanel() {
			const [projects, setProjects] = useState(null)
			const [sel, setSel] = useState(null)
			const [detail, setDetail] = useState(null)
			const [stage, setStage] = useState(null)
			const [stale, setStale] = useState(null) // {ok, at, error}
			const [busy, setBusy] = useState(false)
			const [err, setErr] = useState(null)
			const [nav, setNav] = useState(null)     // 9180 的会话绑定结果
			const [navErr, setNavErr] = useState(null)
			// 页签：概览 / 资料 / 暂缓池。数量由子组件回报，用于页签角标。
			const [tab, setTab] = useState('over')
			const [docN, setDocN] = useState(null)
			const [guardN, setGuardN] = useState(null)
			const [logN, setLogN] = useState(null)
			// 点「＋导入」页签时 +1，作为 ImportWizard 的 key → 重挂载即展开
			const [importOpen, setImportOpen] = useState(0)
			// 大面板默认收起：先给「项目入口卡」，详细进度由主人点开（任务令 §四）
			const [showFull, setShowFull] = useState(false)

			const loadNav = async (sidIn) => {
				const sid = sidIn || currentSessionIdSafe()   // 不用 lastSid：那是上一个对话的身份
				if (!sid) { setNav({ ok: false, error: '未取到会话标识', candidates: [] }); return null }
				try {
					const r = await api('/api/taskcenter/nav/session?sid=' + encodeURIComponent(sid))
					setNav(r); setNavErr(null)
					return r
				} catch (e) {
					const msg = String((e && e.message) || e)
					setNavErr(msg)
					setNav((n) => n || { ok: false, candidates: [] })
					return null
				}
			}

			const loadProjects = async () => {
				try {
					const r = await api('/api/taskcenter/projects')
					if (r.ok !== true) throw new Error(r.error || '接口返回异常')
					setProjects(r.projects || [])
					setStale((s) => ({ ...(s || { at: new Date() }), ok: true, at: new Date() }))
					return r.projects || []
				} catch (e) {
					setStale({ ok: false, at: new Date(), error: String(e && e.message || e) })
					return null
				}
			}
			const loadDetail = async (pid) => {
				try {
					const r = await api('/api/taskcenter/project', { id: pid })
					if (r.ok !== true) throw new Error(r.error || '接口返回异常')
					setDetail(r.project)
					setErr(null)
					setStale({ ok: true, at: new Date() })
				} catch (e) {
					setStale({ ok: false, at: new Date(), error: String(e && e.message || e) })
				}
			}

			useEffect(() => {
				let stop = false
				// B1：插件打开本身也留痕（版本 + 会话），否则"谁在什么时候看过这个面板"没有证据。
				try {
					api('/api/taskcenter/nav/plugin-event?_=1', {
						action: 'plugin.open',
						sid: currentSessionIdSafe() || '',
						version: BUILD,
						note: 'taskcenter 面板挂载',
					}).catch(() => {})
				} catch (e) { /* 日志失败不阻断面板 */ }
				/* 换对话先清场：上一个对话的 sel/detail 一条都不留（任务令 §三.2） */
				const lastTick = { sid: currentSessionIdSafe() }
				const tick = async () => {
					const nowSid = currentSessionIdSafe()
					if (nowSid !== lastTick.sid) { lastTick.sid = nowSid; setSel(null); setDetail(null) }
					// 绑定源只有一个：9180 的 session_bind（`loadNav` 返回的就是它）。
					// ⚠️ 本轮实测修掉的 bug：这里原先用 `projects.session_id === sid` 筛项目，
					//    而 projects.session_id 是 V3 遗留的**单值旧字段，四个正式项目全为空串**，
					//    结果「已经绑定了」也永远筛不到 → 面板一直停在未绑定态、不显示任何项目数据。
					//    session_bind 才是多对话隔离的真实落点，必须只认它。
					const navRes = await loadNav()
					const list = await loadProjects()
					if (stop) return
					const myPid = navRes && navRes.ok && navRes.project && navRes.project.id
						? navRes.project.id : ''
					if (!myPid) {
						// 未绑定 / 服务不可达 / 缺 sid → 明确清空，绝不拿别人的项目顶上
						setSel(null)
						setDetail(null)
						return
					}
					setSel(myPid)
					const inList = (list || []).some((x) => x.id === myPid)
					if (list && list.length > 0 && !inList) {
						// 已绑定的项目不在 9134 列表里（可能正在同步）—— 仍按绑定取详情
					}
					await loadDetail(myPid)
				}
				tick()
				const timer = window.setInterval(tick, POLL_MS)
				return () => { stop = true; window.clearInterval(timer) }
				// eslint-disable-next-line react-hooks/exhaustive-deps
			}, [])

			const refresh = async () => { await loadProjects(); if (sel) await loadDetail(sel) }
			// 绑定本对话到一个项目：只做一次，之后不会被标题/关键词自动改（任务书§5E）
			const doBind = async (pid) => {
				const sid = currentSessionIdSafe()   // 绑定必须用真 sid，绝不借用上一个对话的身份
				if (!sid) { setErr('未取到会话标识，无法绑定'); return }
				if (!pid) return
				setBusy(true)
				try {
					await api('/api/taskcenter/nav/bind', { sid, project_id: pid, batch: 'batch-1' })
					await loadNav(sid)
					setSel(pid)
					await loadDetail(pid)
					await loadProjects()
					setErr(null)
				} catch (e) {
					setErr(String((e && e.message) || e))
				} finally { setBusy(false) }
			}
			const decide = async (cs, accept, reason) => {
				setBusy(true)
				try {
					await api('/api/taskcenter/confirm', { project_id: detail.id, changeset: cs.id, accept, reason: reason || '' })
					await refresh()
				} finally { setBusy(false) }
			}

			const p = detail && (!sel || detail.id === sel) ? detail : null
			const warnList = useMemo(() => (p ? warnings(p) : []), [p && p.updated_at, p && (p.changesets || []).length])
			const sid = currentSessionIdSafe()
			// 「本对话的项目」只从 session_bind 的解析结果拿（nav），不看 projects.session_id。
			const myPid = nav && nav.ok && nav.project && nav.project.id ? nav.project.id : ''
			const mine = myPid ? (projects || []).filter((x) => x.id === myPid) : []
			const others = (projects || []).filter((x) => x.id !== myPid)

			if (projects === null && stale && stale.ok === false) {
				return h('div', { className: 'tcx-root' },
					h('div', { className: 'tcx-err' }, '任务图谱服务（9134）连接失败：', stale.error),
					h('button', { className: 'tcx-btn', onClick: refresh }, '重试'))
			}
			if (projects === null) return h('div', { className: 'tcx-root tcx-dim' }, '正在读取项目…')
			if (projects.length === 0) {
				return h('div', { className: 'tcx-root' },
					h(NavHeader, { nav, navErr, busy, onBind: doBind, sid }),
					h('div', { className: 'tcx-name' }, '任务图谱里还没有项目'),
					h('div', { className: 'tcx-dim', style: { marginTop: 6 } },
						'建项目有两条路：① 上面直接选一个已有项目绑定；② 在这个对话里让 AI 用「项目进度管理」技能建新项目。'),
					h('div', { className: 'tcx-small tcx-dim', style: { marginTop: 10 } },
						'（不造演示数据 —— 空就是空。）'),
					h('div', { style: { marginTop: 10 } },
						h('button', { className: 'tcx-btn tcx-btn-sm', onClick: async () => { await loadNav(); await refresh() } }, '刷新')))
			}
			const isMine = p && mine.some((x) => x.id === p.id)
			return h('div', { className: 'tcx-root', 'data-dsh-plugin': 'taskcenter' },
				h('div', { className: 'tcx-floathead' },
					h('span', {
						className: 'tcx-chip ' + (isMine ? 'tcx-c-current' : 'tcx-c-pending'),
					}, isMine ? '本对话' : '其他对话'),
					h('span', { className: 'tcx-small tcx-dim' }, hhmmss(stale && stale.ok !== false ? stale.at : null)),
					h('button', { className: 'tcx-floatclose', title: '收起', onClick: () => floatBus.close() }, '✕')),
				h(NavHeader, { nav, navErr, busy, onBind: doBind, sid }),
				h(ProjectEntry, {
					nav, navErr, sid, projects, onBind: doBind,
					onRefresh: async () => { await loadNav(); await loadProjects(); if (sel) await loadDetail(sel) },
				}),
				h('div', { className: 'tcx-row', style: { marginBottom: 4 } },
					h('button', {
						className: 'tcx-btn tcx-btn-sm',
						onClick: () => setShowFull((v) => !v),
					}, showFull ? '收起详细进度' : '查看详细进度'),
					h('div', { className: 'tcx-grow' }),
					showFull ? null : h('span', { className: 'tcx-small tcx-dim' }, '默认只看入口，点开才看全量进度')),
				/*
				 * 项目选择器只在「本对话尚未绑定」时出现，作为一次性绑定候选（任务书 §3.10）。
				 * 已绑定时只列本对话自己那一个，长度恒为 1，选择器自动不渲染 ——
				 * 别人的项目名称不会出现在这个对话的界面上。
				 */
				(() => {
					const pickable = !showFull ? [] : (isMine ? mine : [].concat(mine, others))
					return pickable.length > 1
						? h('div', { className: 'tcx-row', style: { marginBottom: 4 } },
							pickable.map((x) => h('button', {
								key: x.id,
								className: 'tcx-selectbtn' + (x.id === sel ? ' on' : ''),
								onClick: () => { setSel(x.id); setStage(null) },
							}, x.name)))
						: null
				})(),
				stale && stale.ok === false
					? h('div', { className: 'tcx-stale' },
						`⚠ 任务图谱服务连接失败（${stale.error}）—— 下面是 ${hhmmss(stale.at)} 最后成功拉取的数据，不代表最新状态`)
					: null,
				(showFull && p) ? h(Frag, null,
					// 顶部阶段缩略条（MiniStages）已按任务书§二移除：主界面不再放任何地图缩略图，
					// 地图只在「打开 FLOW 大图」里以完整页形式出现。函数定义保留（未渲染），便于回退。
					h('div', { className: 'tcx-tabs' },
						h('button', {
							className: 'tcx-tab' + (tab === 'over' ? ' on' : ''),
							onClick: () => setTab('over'),
						}, '概览'),
						h('button', {
							className: 'tcx-tab' + (tab === 'docs' ? ' on' : ''),
							onClick: () => setTab('docs'),
						}, '资料', docN !== null ? h('span', { className: 'n' }, String(docN)) : null),
						h('button', {
							className: 'tcx-tab' + (tab === 'guard' ? ' on' : ''),
							onClick: () => setTab('guard'),
						}, '暂缓池', guardN !== null ? h('span', { className: 'n' }, String(guardN)) : null),
						h('button', {
							className: 'tcx-tab' + (tab === 'log' ? ' on' : ''),
							onClick: () => setTab('log'),
						}, '日志', logN !== null ? h('span', { className: 'n' }, String(logN)) : null),
						h('button', {
							className: 'tcx-tab',
							title: '打开导入向导弹层（概览页里也有）',
							onClick: () => { setTab('over'); setImportOpen((x) => x + 1) },
						}, '＋导入')),
					tab === 'over'
						? h(Frag, null,
							h(Overview, { p }),
							warnList.length > 0
								? h('div', { className: 'tcx-warn' },
									h('b', null, '需要你关注：'),
									h('ul', null, warnList.map((w, k) => h('li', { key: k }, w))))
								: h('div', { className: 'tcx-ok tcx-small' }, '✓ 无需要关注的问题'),
							// 主界面唯一的地图入口：一个按钮 + 一行可复制 URL（不放缩略图、不塞进窄面板）
							h(FlowLaunch, { nav, p }),
							// 目标输入 + 途经点入口 + 确认（步骤：填/贴 → 预览 → 确认）
							h(ImportWizard, {
								pid: p.id, sid, key: 'iw-' + importOpen,
								onDone: async () => { await loadNav(); await loadProjects(); await refresh() },
							}),
							// ── 以下全是技术信息，默认折叠，不影响日常操作 ──
							h('details', { className: 'tcx-details' },
								h('summary', null, '诊断 · 地址 · 路线 · 提示词（技术信息）'),
								h('div', { className: 'body' },
									h(AddrCard, { nav, p }),
									h('div', { style: { marginTop: 8 } },
										h('div', { className: 'tcx-small tcx-dim' },
											`路线图（${(p.stage_plan || []).length} 阶段 · 以正式路线图为准）`),
										h(Roadmap, { p, selected: stage, onPick: (i) => setStage(i === stage ? null : i) }),
										stage !== null && stage !== undefined ? h(StageDetail, { p, i: stage }) : null),
									h(PromptBox, { pid: p.id, sid }))),
							h('details', { className: 'tcx-details' },
								h('summary', null, `待确认变更（${(p.changesets || []).filter((c) => c.status === 'needs_confirm').length}）`),
								h('div', { className: 'body' }, h(PendingChanges, { p, busy, onDecide: decide }))),
							h('details', { className: 'tcx-details' },
								h('summary', null, '全部任务（按阶段）'),
								h('div', { className: 'body' }, h(AllTasks, { p }))),
							h('details', { className: 'tcx-details' },
								h('summary', null, '变更历史'),
								h('div', { className: 'body' }, h(History, { p }))))
						: tab === 'docs'
							? h(DocsTab, { pid: p.id, onCount: setDocN })
							: tab === 'log'
								? h(LogTab, { pid: p.id, sid, onCount: setLogN })
								: h(GuardTab, { pid: p.id, onCount: setGuardN }),
					h(SyncBar, { pid: p.id }))
					: h('div', { className: 'tcx-small tcx-dim', style: { marginTop: 4 } },
						navErr ? ('读取失败：' + navErr)
							: (!nav ? '正在读取（本对话绑定与项目详情）…'
								: (nav.ok !== true ? '读取失败：' + (nav.error || '接口返回异常')
									: (myPid ? '已绑定，点上面「查看详细进度」展开' : '未绑定 —— 未启用项目监督')))),
				h('div', { className: 'tcx-row', style: { marginTop: 4 } },
					h('span', { className: 'tcx-small tcx-dim' }, '数据源：任务图谱 9134 · ' + BUILD),
					h('div', { className: 'tcx-grow' }),
					h('button', { className: 'tcx-btn tcx-btn-sm', onClick: refresh }, '刷新')))
		}

		// ───────────────────────── 挂载（照 dsh-purge：输入框右侧按钮 + shell.overlay 悬浮窗） ─────────────────────────
		const floatBus = {
			open: false,
			subs: new Set(),
			toggle() { this.open = !this.open; this.subs.forEach((f) => { try { f(this.open) } catch { /* 单订阅坏不连坐 */ } }) },
			close() { if (!this.open) return; this.open = false; this.subs.forEach((f) => { try { f(false) } catch { /* 同上 */ } }) },
			sub(f) { this.subs.add(f); return () => this.subs.delete(f) },
		}
		let injectedSessions = null
		let injectedWorkspace = null
		function currentSessionIdSafe() {
			try {
				const selected = injectedWorkspace && injectedWorkspace.selection && injectedWorkspace.selection.getSnapshot && injectedWorkspace.selection.getSnapshot().sessionId
				if (typeof selected === 'string' && selected) return selected
			} catch { /* 无快照服务时走兜底 */ }
			try {
				const snap = injectedSessions && injectedSessions.list && injectedSessions.list.getSnapshot && injectedSessions.list.getSnapshot()
				if (snap && typeof snap.current === 'string' && snap.current) return snap.current
			} catch { /* 同上 */ }
			return ''
		}
		/* ── 提示词怎样真正进到「当前这个对话」────────────────────────────────────
		   实测接口（DSH 客户端 cordis 服务 ctx.conversation = IConversation）：
		     · conversation.input.for(sessionScope).setDraft(text)  → 写进输入框，不发送
		     · conversation.send(text)                             → 直接发出去
		   主人没有点头就不代发，所以只用 setDraft；取不到就退回剪贴板，
		   并把「到底走通哪条」原样写进 9180 的 prompt.sent 日志 —— 不假装注入成功。 */
		let pluginCtx = null
		function _msg(e) { return String((e && e.message) || e) }
		function _svc(name) {
			try {
				if (pluginCtx && typeof pluginCtx.get === 'function') return pluginCtx.get(name)
			} catch { /* 服务不存在即回落 */ }
			return null
		}
		function _sessionScope(sid) {
			const s = _svc('sessions')
			for (const fn of ['scopeOf', 'scope', 'for']) {
				try {
					if (s && typeof s[fn] === 'function') {
						const v = s[fn](sid)
						if (v) return v
					}
				} catch { /* 试下一个 */ }
			}
			return null
		}
		function injectPromptIntoComposer(sid, text) {
			const out = { ok: false, via: '', error: '' }
			const conv = _svc('conversation')
			if (conv && conv.input && typeof conv.input.for === 'function') {
				try {
					const face = conv.input.for(_sessionScope(sid))
					if (face && typeof face.setDraft === 'function') {
						face.setDraft(text)
						out.ok = true
						out.via = 'composer.setDraft'
						return out
					}
					out.error = 'for() 没有返回带 setDraft 的输入面板'
				} catch (e) { out.error = 'setDraft: ' + _msg(e) }
			} else {
				out.error = '宿主没有 conversation.input 服务'
			}
			try {
				if (navigator.clipboard && navigator.clipboard.writeText) {
					navigator.clipboard.writeText(text)
					out.via = 'clipboard'
					return out
				}
			} catch (e) { out.error += ' / clipboard: ' + _msg(e) }
			out.via = 'none'
			return out
		}
		function InputRightBtn({ sessionId }) {
			const [on, setOn] = useState(floatBus.open)
			useEffect(() => floatBus.sub((v) => setOn(v)), [])
			useEffect(() => { if (sessionId) lastSid.v = sessionId }, [sessionId])
			return h('button', {
				className: 'tcx-dockbtn' + (on ? ' on' : ''),
				title: '任务进度（本对话的项目监督）',
				onClick: () => floatBus.toggle(),
			}, '📈 进度')
		}
		const lastSid = { v: '' }
		function FloatHost() {
			const [open, setOpen] = useState(floatBus.open)
			useEffect(() => floatBus.sub((v) => setOpen(v)), [])
			if (!open) return null
			return h('div', { className: 'tcx-float', 'data-dsh-plugin': 'taskcenter' }, h(TaskCenterPanel))
		}
		/* ── DSH 右侧「项目地图」面板 ─────────────────────────────────────
		   走 DSH 自带的 sidebarRightTabs（与 dsh-memoir 同款用法），
		   在右侧竖长区域里直接嵌 FLOW 地图的独立网页，不把前端源码搬进插件。
		   项目身份只取本对话的会话绑定：绑定换了 → pid 变了 → iframe 的 key 变了
		   → 换一张全新 iframe，旧内容不会残留，两个对话之间不会串台。 */
		const FLOW_ORIGIN = 'http://127.0.0.1:9180'   // 导航服务只监听回环，必须同机访问
		const FLOW_SIDEBAR_ID = 'dsh-taskcenter-flow'

		function FlowPane({ sessionId }) {
			const [st, setSt] = useState({ phase: 'loading', pid: '', why: '' })
			const [nonce, setNonce] = useState(0)
			useEffect(() => {
				let stop = false
				const load = async () => {
					const sid = sessionId || currentSessionIdSafe()
					if (!sid) { if (!stop) setSt({ phase: 'nosid', pid: '', why: '' }); return }
					try {
						const r = await api('/api/taskcenter/nav/session?sid=' + encodeURIComponent(sid))
						if (stop) return
						if (r && r.ok && r.project && r.project.id) setSt({ phase: 'ok', pid: r.project.id, why: '' })
						else setSt({ phase: 'unbound', pid: '', why: (r && r.error) || '' })
					} catch (e) {
						if (!stop) setSt({ phase: 'err', pid: '', why: String((e && e.message) || e) })
					}
				}
				load()
				const timer = window.setInterval(load, 15000)
				return () => { stop = true; window.clearInterval(timer) }
				// eslint-disable-next-line react-hooks/exhaustive-deps
			}, [sessionId, nonce])

			if (st.phase === 'ok') {
				return h('div', { className: 'tcx-flowpane' },
					h('iframe', {
						key: st.pid,                    // 项目变 → 换新 iframe，杜绝旧项目内容残留
						className: 'tcx-flowframe',
						src: FLOW_ORIGIN + '/ui/b?project=' + encodeURIComponent(st.pid),
						title: '项目地图 · FLOW',
					}))
			}
			const text = {
				loading: '正在读取本对话的项目绑定…',
				nosid: '未取到本对话的会话标识，无法确定该显示哪个项目。',
				unbound: '当前对话尚未绑定项目。点聊天框右侧「📈 进度」完成一次绑定后，这里会自动出现地图。',
				err: '读取项目绑定失败：',
			}[st.phase] || ''
			return h('div', { className: 'tcx-flowpane tcx-flowpane-empty', 'data-state': st.phase },
				h('div', { className: 'tcx-small' }, text),
				st.why ? h('div', { className: 'tcx-small tcx-dim', style: { marginTop: 6 } }, st.why) : null,
				st.phase === 'err' || st.phase === 'unbound'
					? h('button', {
						className: 'tcx-btn tcx-btn-sm', style: { marginTop: 10 },
						onClick: () => { setSt({ phase: 'loading', pid: '', why: '' }); setNonce((n) => n + 1) },
					}, '重试')
					: null)
		}

		function registerPanel(ctx) {
			const slots = ctx.slots
			const disposers = []
			disposers.push(slots.inject('conversation.input.right', () => slots.register({
				name: 'conversation.input.right',
				id: 'dsh-taskcenter-floatbtn',
				order: 30,
				inject: (sessionId) => ({ sessionId }),
			}, InputRightBtn)))
			disposers.push(slots.inject('shell.overlay', () => slots.register({
				name: 'shell.overlay',
				id: 'dsh-taskcenter-float',
				order: 60,
			}, () => h(FloatHost))))
			/*
			 * 右侧「项目地图」页签。注册方式照抄 dsh-memoir（同机已验证可用的写法）：
			 * sidebarRightTabs.register 出页签与引导项，两个 slot 分别出内容与标题。
			 * 任何一步不可用都整体回滚，浮窗与按钮照常工作 —— 不让可选面板拖垮插件。
			 */
			try {
				const pending = ctx.inject(['sidebarRightTabs'], (sidebarCtx) => {
					sidebarCtx.effect(() => {
						const owned = []
						const cleanup = () => {
							for (const dispose of owned.splice(0).reverse()) { try { dispose() } catch { /* 卸载竞态 */ } }
						}
						try {
							owned.push(sidebarCtx.sidebarRightTabs.register({
								id: FLOW_SIDEBAR_ID,
								kind: FLOW_SIDEBAR_ID,
								keepMounted: false,
								title: () => '项目地图',
								guide: [{
									id: FLOW_SIDEBAR_ID,
									order: 40,
									title: () => '项目地图',
									description: () => '本对话项目的 FLOW 路线图',
								}],
							}))
							owned.push(sidebarCtx.slots.inject('sidebar.right.pane.tab', () => sidebarCtx.slots.register({
								name: 'sidebar.right.pane.tab',
								key: FLOW_SIDEBAR_ID,
							}, FlowPane)))
							owned.push(sidebarCtx.slots.inject('sidebar.right.pane.tab.title', () => sidebarCtx.slots.register({
								name: 'sidebar.right.pane.tab.title',
								key: FLOW_SIDEBAR_ID,
							}, () => h('span', null, '项目地图'))))
						} catch (e) {
							cleanup()
							try { ctx.logger?.warn?.('dsh-taskcenter-ui: 右侧项目地图面板注册失败，浮窗不受影响: ' + String((e && e.message) || e)) } catch { /* 无 logger */ }
						}
						return cleanup
					}, 'dsh-taskcenter-ui: right pane')
				})
				if (pending && typeof pending.dispose === 'function') disposers.push(() => pending.dispose())
			} catch { /* 无 sidebarRightTabs 服务：右侧面板不出现，浮窗与按钮仍可用 */ }
			return () => { for (const dispose of disposers.splice(0)) { try { dispose() } catch { /* 卸载竞态 */ } } }
		}

		function apply(ctx) {
			installStyle()
			pluginCtx = ctx   /* 供「把提示词写进输入框」用；服务在运行时探测，不靠猜 */
			try {
				if (typeof ctx.inject === 'function') {
					ctx.inject(['sessions', 'uiWorkspace'], (host) => {
						injectedSessions = host.sessions || injectedSessions
						injectedWorkspace = host.uiWorkspace || injectedWorkspace
					})
				}
			} catch { /* 服务缺失时按钮 inject 的 sessionId 兜底 */ }
			const dispose = registerPanel(ctx)
			if (typeof ctx.effect === 'function') ctx.effect(() => dispose, 'dsh-taskcenter-ui: float')
		}

		exports.apply = apply
		exports.inject = ['slots']
		exports.name = 'dsh-taskcenter-ui-client'
		return module.exports
	},
})
