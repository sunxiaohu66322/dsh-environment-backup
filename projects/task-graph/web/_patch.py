"""
_patch.py — 把 react-flow-demo 的画布改造成 Task Graph 版

只做两件事，其余 1156 行原样复用：
  ① 用 parent_of 边建**真树**，替掉原来"按聚类把任务串成一条直线"的写法
  ② 布局方向 LR（横向长链）→ TB（自上而下分叉）

不碰：TaskNode / GradientEdge / EditPanel / dagre / MiniMap / Controls / 拖拽 / 缩放
"""
import os
import re
import shutil
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
DEMO = r"I:\react-flow-demo"
SRC = os.path.join(HERE, "src")

NEW_FUNC = r'''// ─── Build flow: 用 parent_of 边建真树（Task Graph 版）───
// 与原版差别：原版按 clusterTasks 把任务**串成一条直线**（任务i-1 → 任务i），
// 所以永远看不到分叉。这里改成从 edges 里的 parent_of 建树，孙任务自然向下展开。
function buildCategoryFlow(cat, tasks, colorMode, styles, drafts) {
  const color = CAT_COLORS[cat] || '#484f58';
  const nodes = []; const edges = [];
  const nodeStyle = (id) => styles?.nodes?.[id] || {};

  const inCat = (tasks || []).filter(t => t.task_id && (t.category || '未分类') === cat);
  const idSet = new Set(inCat.map(t => t.task_id));
  const childOf = {}; const hasParent = new Set();
  const cross = [];

  Object.entries(styles?.edges || {}).forEach(([eid, e]) => {
    if (!e.source || !e.target) return;
    const srcIn = idSet.has(e.source), dstIn = idSet.has(e.target);
    if (!srcIn && !dstIn) return;
    if (e.kind === 'parent_of') {
      if (!srcIn || !dstIn) return;                 // 跨泳道的父子线由对面泳道画
      (childOf[e.source] = childOf[e.source] || []).push(e.target);
      hasParent.add(e.target);
    } else {
      cross.push([eid, e]);
    }
  });

  const mk = (t) => ({
    id: t.task_id, type: 'taskNode',
    position: nodeStyle(t.task_id).position || { x: 0, y: 0 },
    data: {
      label: t.title || '无标题', category: cat, status: t.status || 'pending',
      progress: t.progress_pct || 0, blocking: t.blocking_reason, priority: t.priority,
      icon: t.icon, description: t.description, source_session: t.source_session,
      is_manual: t.is_manual ? true : false,
      is_locked: t.is_locked ? true : false,
      bgColor: nodeStyle(t.task_id).bgColor,
      bgOpacity: nodeStyle(t.task_id).bgOpacity,
      cardSize: nodeStyle(t.task_id).cardSize,
      tags: Array.isArray(nodeStyle(t.task_id).tags) ? nodeStyle(t.task_id).tags : [],
      created_at: t.created_at, updated_at: t.updated_at,
    },
  });
  inCat.forEach(t => nodes.push(mk(t)));

  const mkEdge = (eid, source, target, label, stroke, dashed) => ({
    id: eid, source, target, animated: false, label: label || '',
    labelStyle: { fill: colorMode === 'light' ? '#1a1a1a' : '#c9d1d9', fontSize: 11, fontWeight: 600 },
    labelBgStyle: { fill: colorMode === 'light' ? '#ffffff' : '#161b22' },
    labelBgPadding: [4, 2], labelBgBorderRadius: 4,
    style: { stroke, strokeWidth: 2, opacity: 0.95, strokeDasharray: dashed ? '5 4' : undefined },
    markerEnd: { type: MarkerType.ArrowClosed, color: stroke, width: 14, height: 14 },
  });

  // 树（实线，用本泳道颜色）
  Object.entries(childOf).forEach(([p, kids]) => {
    kids.forEach(c => edges.push(mkEdge(`e-${p}-${c}`, p, c, '', color, false)));
  });
  // 非父子关系（依赖/来源/分支/备选…）用蓝色虚线画，一眼与树区分
  cross.forEach(([eid, e]) => {
    if (!idSet.has(e.source) || !idSet.has(e.target)) return;
    edges.push(mkEdge(eid, e.source, e.target, e.label || '', '#58a6ff', true));
  });

  // 待审卡片（AI 提议，pending=1）：挂到本泳道任意节点旁，等待人工点采纳/拒绝
  const draftCatMap = { 'bug': '调试', 'improvement': '开发', 'infrastructure': '运维',
                        'feature': '开发', 'research': '调研', 'ops': '运维' };
  (drafts || []).filter(d => (draftCatMap[d.category] || d.category || '未分类') === cat)
    .forEach(draft => {
      const tid = `draft-${draft.draft_id}`;
      if (nodes.find(n => n.id === tid)) return;
      nodes.push({
        id: tid, type: 'taskNode',
        position: nodeStyle(tid).position || { x: 0, y: 0 },
        data: {
          label: draft.title || '待审任务', category: cat, status: draft.status || 'pending',
          progress: draft.progress_pct || 0, priority: draft.priority, icon: '❓',
          description: draft.evidence || '（AI 提议，待人工确认）', is_draft: true,
          bgColor: '#8957e5', bgOpacity: 25,
        }
      });
    });

  // 有人拖过 → 保留手工坐标，只给没坐标的跑布局
  const posMap = {};
  nodes.forEach(n => { const p = nodeStyle(n.id).position; if (p) posMap[n.id] = p; });
  const needLayout = nodes.filter(n => !posMap[n.id]);
  if (needLayout.length > 0) {
    const laid = dagreLayout(needLayout, edges.filter(e => !e.id.startsWith('draft-')), 'TB');
    laid.nodes.forEach(n => { posMap[n.id] = n.position; });
  }
  return {
    nodes: nodes.map(n => ({ ...n, position: posMap[n.id] || n.position })),
    edges: edges.map(e => ({ ...e, type: e.type || 'gradient' })),
  };
}
'''


def main():
    os.makedirs(SRC, exist_ok=True)
    # 复制画布源码
    for f in ("App.jsx", "main.jsx", "App.css", "index.css"):
        shutil.copy2(os.path.join(DEMO, "src", f), os.path.join(SRC, f))
    for f in ("index.html",):
        shutil.copy2(os.path.join(DEMO, f), os.path.join(HERE, f))
    if os.path.isdir(os.path.join(DEMO, "public")):
        dst = os.path.join(HERE, "public")
        if not os.path.isdir(dst):
            shutil.copytree(os.path.join(DEMO, "public"), dst)

    # vite 配置：相对 base（从任意路径提供都能加载）+ 输出到本目录 dist
    with open(os.path.join(HERE, "vite.config.js"), "w", encoding="utf-8") as f:
        f.write("""import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// base 用相对路径：不论服务挂在 / 还是子路径，资源都能找到
export default defineConfig({
  base: './',
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true },
})
""")

    # package.json（去掉 eslint 依赖，减少解析面）
    with open(os.path.join(HERE, "package.json"), "w", encoding="utf-8") as f:
        f.write("""{
  "name": "task-graph-canvas",
  "private": true,
  "version": "1.0.0",
  "type": "module",
  "scripts": { "build": "vite build" },
  "dependencies": {
    "@dagrejs/dagre": "^3.0.0",
    "@xyflow/react": "^12.11.0",
    "dagre": "^0.8.5",
    "react": "^19.2.6",
    "react-dom": "^19.2.6"
  },
  "devDependencies": {
    "@vitejs/plugin-react": "^4.7.0",
    "vite": "^5.4.21"
  }
}
""")

    # ── 打补丁：只替换 buildCategoryFlow ──
    app = os.path.join(SRC, "App.jsx")
    with open(app, "r", encoding="utf-8") as f:
        src = f.read()
    lines = src.split("\n")
    start = end = None
    for i, ln in enumerate(lines):
        if ln.startswith("// ─── Build flow"):
            start = i
        if start is not None and ln == "}" and i > start and "dagreLayout(nodes, edges, 'LR')" in "\n".join(lines[start:i]):
            end = i
            break
    if start is None or end is None:
        print(f"[FAIL] 定位 buildCategoryFlow 失败 start={start} end={end}")
        return 1
    print(f"替换 App.jsx 第 {start+1}..{end+1} 行（{end-start+1} 行）→ 新实现")
    out = lines[:start] + NEW_FUNC.split("\n") + lines[end + 1:]
    new_src = "\n".join(out)
    # 保留一份原版备份，便于对照
    with open(app + ".orig", "w", encoding="utf-8") as f:
        f.write(src)
    with open(app, "w", encoding="utf-8") as f:
        f.write(new_src)
    print(f"App.jsx: {len(src)} → {len(new_src)} 字节")
    for chk in ("parent_of", "'TB'", "buildCatList"):
        print(f"  含 {chk!r}: {chk in new_src}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
