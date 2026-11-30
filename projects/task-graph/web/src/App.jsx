/* 任务图谱 —— 时间轴 / 鱼骨视图。
 *
 * 主人原话（2026-10-04）：
 *   「我出一个目标就是一个新的鱼骨图，然后时间轴图，各种的一路往下做，
 *     那可能产生新的分支。用现在这样的组织结构图来做导图，会不会不合适啊？
 *     你看看能不能帮我换成时间轴图。」
 *
 * 于是主视图从「组织架构树（TB 分叉）」改成**泳道时间轴**：
 *
 *   横轴 = 时间     → 从左到右读就是"先做什么、后做什么"，这是任务最自然的读法
 *   泳道 = 一条鱼骨 → 每个"目标"（根任务）占一条水平泳道，鱼头在左、鱼尾在右
 *   泳道内分层     → 目标下再开的分支（子任务）往下方分层展开，就是鱼刺
 *
 * 布局原理（鱼骨图/甘特图的标准做法，不是自己发明）：**拓扑分层**。
 *   第 0 层 = 根任务；第 n 层 = 所有前置都在第 <n 层的任务。
 *   同一层内按原始顺序从"鱼头"往右排；开新分支 = 换一行 → 天然形成鱼刺。
 *   这样位置本身就编码了先后关系，不需要人去猜箭头方向。
 *
 * 数据源唯一：/api/graph 的 nodes + edges（parent_of + depends_on 都算先后关系）。
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import {
  ReactFlow, Background, Controls, MiniMap,
  Handle, Position, useNodesState, useEdgesState,
  MarkerType,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import './App.css'

// ── 状态定义 ──────────────────────────────────────────────
const STATUS = {
  IDEA:      { label: '想法',   color: '#a78bfa', done: false },
  INBOX:     { label: '收件箱', color: '#94a3b8', done: false },
  PLANNED:   { label: '已规划', color: '#60a5fa', done: false },
  READY:     { label: '待开工', color: '#22d3ee', done: false },
  ACTIVE:    { label: '进行中', color: '#2563eb', done: false, live: true },
  BLOCKED:   { label: '卡住',   color: '#ef4444', done: false, live: true },
  PAUSED:    { label: '暂停',   color: '#f59e0b', done: false },
  DONE:      { label: '已完成', color: '#16a34a', done: true  },
  CANCELLED: { label: '已取消', color: '#64748b', done: true  },
  ARCHIVED:  { label: '已归档', color: '#475569', done: true  },
  AI_PENDING:{ label: '待确认', color: '#d946ef', done: false },
}
const ALIAS = {
  completed: 'DONE', pending: 'INBOX', in_progress: 'ACTIVE', doing: 'ACTIVE',
  todo: 'PLANNED', blocked: 'BLOCKED', paused: 'PAUSED', cancelled: 'CANCELLED',
  canceled: 'CANCELLED', archived: 'ARCHIVED', idea: 'IDEA', done: 'DONE',
  active: 'ACTIVE', ready: 'READY', inbox: 'INBOX', planned: 'PLANNED',
}
const st = (s) => {
  if (!s) return { label: '?', color: '#94a3b8', done: false }
  const k = STATUS[s] ? s : (ALIAS[String(s).toLowerCase()] || null)
  return STATUS[k] || { label: String(s), color: '#94a3b8', done: false }
}
const STATUS_ORDER = ['IDEA', 'INBOX', 'PLANNED', 'READY', 'ACTIVE', 'BLOCKED',
                      'PAUSED', 'DONE', 'CANCELLED', 'ARCHIVED', 'AI_PENDING']

// 归一化：库里混着 'completed' 和 'DONE' 两种写法，一律折成 key，避免同状态被算成两类
const canon = (s) => {
  if (!s) return ''
  return STATUS[s] ? s : (ALIAS[String(s).toLowerCase()] || String(s))
}

const PRIO = {
  P0: { label: 'P0 最急', color: '#ef4444' },
  P1: { label: 'P1 重要', color: '#f59e0b' },
  P2: { label: 'P2 一般', color: '#3b82f6' },
  P3: { label: 'P3 有空', color: '#64748b' },
}
const prio = (p) => PRIO[p] || PRIO.P2

const EDGE_KIND = {
  parent_of:    { label: '',     color: '#64748b', dash: null,      w: 2   },
  depends_on:   { label: '依赖', color: '#3b82f6', dash: '6 4',     w: 1.8 },
  blocks:       { label: '阻塞', color: '#ef4444', dash: '2 3',     w: 1.8 },
  derived_from: { label: '来源', color: '#8b5cf6', dash: '1 4',     w: 1.6 },
  relates_to:   { label: '相关', color: '#14b8a6', dash: '6 4 2 4', w: 1.4 },
  branch_of:    { label: '分支', color: '#f59e0b', dash: '8 3',     w: 1.8 },
  option_of:    { label: '备选', color: '#ec4899', dash: '4 3 1 3', w: 1.6 },
}

// ── 几何常数（改这里就够，别散落各处）──────────────────────
// ⚠️ 2026-10-05 实测：55 个任务、23 条泳道排下来 1174×1772px，视口装不下，
//    而 fitView 的下限 0.4 让卡片只有 99×46px（字糊）。放开下限反而更糊（0.18）。
//    真正的解法是**把网格压实**：下面这几档是按「一屏放得下 + 字号仍可读」量出来的，
//    不要凭手感调回去 —— 改完必须用 _量_重点.mjs 复核 zoom 与卡片屏上尺寸。
const NODE_W = 248
const NODE_H = 116
const GAP_X  = 78    // 同层卡片水平间距：留得下箭头和标签
const GAP_Y  = 138   // 层与层的垂直间距（= 卡片高 + 留白）
const LANE_PAD = 46  // 泳道内边距
const LANE_GAP = 54  // 泳道之间
const GOAL_W = 300   // 鱼头卡片宽
const GOAL_H = 116
const TICK_W = 116   // 时间刻度卡宽度
// 折行块之间的额外行距：同一层的第 2 折行块紧贴上一块，不按整层 GAP_Y 让位
const BAND_GAP = 22

const FoldCtx = createContext(() => {})

// ── 自定义节点 ────────────────────────────────────────────
// 视觉权重：一眼看出重点。四档从亮到暗（见 App.css 的 w-hot/w-warm/w-dim/w-mute）。
// 判据只看「离完成多远」，不看优先级 —— 优先级已经由左侧色条表达，两者别互相打架。
//   进行中/卡住/待确认 → hot（最亮）
//   已规划/待开工      → warm
//   收件箱             → dim
//   已完成/已取消/归档 → mute
function weight(d) {
  const s = st(d.status)
  if (d.pending) return 'w-hot'
  const k = canon(d.status)
  if (k === 'ACTIVE' || k === 'BLOCKED') return 'w-hot'
  if (k === 'PLANNED' || k === 'READY') return 'w-warm'
  if (s.done) return 'w-mute'
  return 'w-dim'
}

// 卡片上要显示：编号（#07）、优先级色条、标题、状态、进度、子任务计数
function TaskNode({ data, selected }) {
  const onToggle = useContext(FoldCtx)
  const s = st(data.status)
  const p = prio(data.priority)
  const hot = data.priority === 'P0' || data.priority === 'P1'
  return (
    <div
      className={'tg-node ' + weight(data)
                 + (selected ? ' sel' : '') + (data.is_focus ? ' focus' : '')
                 + (data.pending ? ' pend' : '') + (s.done ? ' isdone' : '')
                 + (data.live ? ' running' : '')}
      style={{ borderLeftColor: data.is_focus ? 'var(--hot)' : p.color,
               borderTopColor: 'var(--line)', borderRightColor: 'var(--line)',
               borderBottomColor: 'var(--line)' }}
      title={data.label}
    >
      <Handle type="target" position={Position.Top} />
      <Handle type="target" position={Position.Left} id="l" />
      {/* 顶部：编号 + 优先级 + 折叠 */}
      <div className="tg-nhead">
        <span className="tg-num">{data.seq}</span>
        <span className="tg-pri" style={{ background: p.color }} title={p.label}>
          {data.priority || 'P2'}
        </span>
        {data.is_focus && <span className="tg-focustag">★焦点</span>}
        {data.pending && <span className="tg-pendtag">待确认</span>}
        {data.layer > 1 && !data.is_focus && !data.pending && (
          <span className="tg-steptag">第{data.layer}步</span>
        )}
        <span className="tg-spacer" />
        {data.has_kids && (
          <button
            className="tg-fold"
            title={data.collapsed ? '展开子任务' : '收起子任务'}
            onClick={(e) => { e.stopPropagation(); e.preventDefault(); onToggle(data.id) }}
          >{data.collapsed ? '▸' : '▾'}</button>
        )}
      </div>

      <div className="tg-title">{data.label}</div>

      <div className="tg-meta">
        <span className="tg-dot" style={{ background: s.color }} />
        <span style={{ color: s.color, fontWeight: 600 }}>{s.label}</span>
        <span className="tg-spacer" />
        {data.progress > 0 && <span className="tg-pct">{Math.round(data.progress)}%</span>}
      </div>

      {data.children_total > 0 && (
        <div className="tg-roll">
          <div className="tg-pbar">
            <i style={{ width: (data.children_total ? (data.children_done / data.children_total) * 100 : 0) + '%' }} />
          </div>
          <span>{data.children_done}/{data.children_total}</span>
        </div>
      )}
      <Handle type="source" position={Position.Bottom} />
      <Handle type="source" position={Position.Right} id="r" />
    </div>
  )
}

// 鱼头：一条泳道的目标本身。做得比普通卡片宽，一眼看出"这是这条鱼骨的头"
function GoalNode({ data, selected }) {
  return (
    <div className={'tg-lane' + (selected ? ' sel' : '')
                    + (data.is_focus ? ' focus' : '')}>
      <Handle type="target" position={Position.Left} />
      <div className="tg-nhead">
        <span className="tg-num">{data.seq}</span>
        {data.is_focus && <span className="tg-focustag">★焦点</span>}
        <span className="tg-spacer" />
        <span className="tg-dim" style={{ fontSize: 10 }}>目标 / 鱼头</span>
      </div>
      <div className="tg-lane-goal">{data.label}</div>
      <div className="tg-lane-meta">
        <span className="tg-pbar"><i style={{ width: (data.done_pct || 0) + '%' }} /></span>
        <span><b>{data.done_n}</b>/{data.total_n}</span>
        <span className="tg-dim">{Math.round(data.done_pct || 0)}%</span>
      </div>
      <Handle type="source" position={Position.Right} />
    </div>
  )
}

// 时间刻度：站在每条泳道最左边，标"起点 / 第1步 / 第2步 …"
function TickNode({ data }) {
  return (
    <div className={'tg-tick' + (data.faint ? ' faint' : '')}>
      <Handle type="target" position={Position.Left} style={{ opacity: 0 }} />
      {data.text}
    </div>
  )
}

const nodeTypes = { task: TaskNode, goal: GoalNode, tick: TickNode }

// ══════════════════════════════════════════════════════════
// 布局：泳道时间轴（鱼骨）
// ══════════════════════════════════════════════════════════
function layout(nodes, edges) {
  const byId = {}
  nodes.forEach((n) => { byId[n.id] = n })
  const ids = new Set(nodes.map((n) => n.id))

  // 先后关系：parent_of 与 depends_on 都读作"src 在 dst 之前"
  const prec = edges.filter((e) =>
    (e.kind === 'parent_of' || e.kind === 'depends_on') && ids.has(e.src) && ids.has(e.dst))
  const kids = {}
  prec.forEach((e) => { (kids[e.src] ||= []).push(e.dst) })
  const hasPar = new Set(prec.map((e) => e.dst))

  // 顺序：created_at 稳定排序，保证同一份数据每次布局一致
  const ord = {}
  nodes.slice()
    .sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || ''))
                 || String(a.id).localeCompare(String(b.id)))
    .forEach((n, i) => { ord[n.id] = i })

  // 鱼头（根任务）。按原始顺序，这样"我出一个目标"就按出的顺序从上往下排。
  const roots = nodes.filter((n) => !hasPar.has(n.id)).map((n) => n.id)
    .sort((a, b) => ord[a] - ord[b])

  // 连通块：一条鱼骨 = 一个根 + 它的全部后代
  const owner = {}
  const seen = new Set()
  const mark = (id, root) => {
    if (seen.has(id)) return
    seen.add(id); owner[id] = root
    ;(kids[id] || []).forEach((c) => mark(c, root))
  }
  roots.forEach((r) => mark(r, r))
  // 孤立节点（有环或没连上）：各成一条泳道，不许消失
  const orphan = []
  nodes.forEach((n) => { if (!seen.has(n.id)) { orphan.push(n.id); mark(n.id, n.id) } })

  const lanes = roots.concat(orphan).map((r) => {
    const mem = nodes.filter((n) => owner[n.id] === r).map((n) => n.id)
      .sort((a, b) => ord[a] - ord[b])
    return { root: r, members: mem }
  })

  // ── 泳道内：拓扑分层（第 n 层 = 所有前置都在 <n 层）────────
  const pos = {}
  let cursorY = 0
  let maxRight = 0

  lanes.forEach((lane) => {
    const mem = lane.members
    const ms = new Set(mem)
    const depth = {}
    mem.forEach((id) => { depth[id] = 0 })
    // 松弛法：最多次数 = 节点数，环也不会死循环
    for (let k = 0; k < mem.length; k++) {
      let moved = false
      prec.forEach((e) => {
        if (!ms.has(e.src) || !ms.has(e.dst)) return
        if (depth[e.dst] < depth[e.src] + 1) { depth[e.dst] = depth[e.src] + 1; moved = true }
      })
      if (!moved) break
    }

    const layers = {}
    mem.forEach((id) => { (layers[depth[id]] ||= []).push(id) })
    const keys = Object.keys(layers).map(Number).sort((a, b) => a - b)

    let laneBottom = 0
    keys.forEach((d) => {
      const row = layers[d].sort((a, b) => ord[a] - ord[b])
      // ⚠️ 布局的目标是「一屏看得清」，不是「忠实画出层数」。
      // 实测（2026-10-05）：55 个任务里有 37 个是同一层兄弟 → 一条 652px 宽、
      // 1827px 高的窄带，fitView 只能缩到 0.4，卡片 99×46px，字全糊。
      // 所以：层数越深，每行的列数越宽 —— 把「又高又窄」压成「接近方形」。
      // 越深的层通常节点越多，给越多列；根层窄（它是鱼头，只该占一格）。
      const PER_ROW = d === 0 ? 3 : (d === 1 ? 8 : 10)
      const rowsInLayer = Math.ceil(row.length / PER_ROW)
      row.forEach((id, i) => {
        const band = Math.floor(i / PER_ROW)   // 第几个折行块
        const col = i % PER_ROW                // 块内第几列
        const x = (d === 0 ? GOAL_W + 30 : 0) + col * (NODE_W + GAP_X)
        // 折行块之间只留 BAND_GAP（不是整层 GAP_Y）—— 同一"期"的兄弟，
        // 视觉上仍是一组，但纵向收紧 116px/块，直接决定能不能一屏放下。
        const y = cursorY + d * GAP_Y + band * (NODE_H + BAND_GAP)
        pos[id] = { x, y, depth: d, band }
        if (y + NODE_H > laneBottom) laneBottom = y + NODE_H
      })
      // 折行后这一层实际占几行，供泳道高度计算
      if (rowsInLayer > 1) {
        const extraY = cursorY + d * GAP_Y + (rowsInLayer - 1) * (NODE_H + BAND_GAP) + NODE_H
        if (extraY > laneBottom) laneBottom = extraY
      }
    })
    // 泳道最右缘 → 给下一条泳道让位
    lane.layers = keys.length
    lane.members.forEach((id) => {
      const r = pos[id].x + (pos[id].depth === 0 ? GOAL_W : NODE_W)
      if (r > maxRight) maxRight = r
    })
    lane.top = cursorY
    lane.bottom = laneBottom
    // ⚠️ 21 / 23 条泳道只装了 1 个节点（孤儿任务、单个的 DSH 看板卡）。
    //    每条泳道独占一整行 = 116px，21 条就是 2436px 纯浪费 ——
    //    实测纵向 1772px 里绝大部分是它，逼得 fitView 缩到 0.4（卡片 99×46，字糊）。
    //    所以：成员 ≤ SINGLETON_MAX 的**小泳道合并成一行**并排摆，不再各占一行。
    //    大泳道（真在用的两条）保持独占整行，它们才需要横向铺开的空间。
    const SINGLETON_MAX = 1
    lane.singleton = mem.length <= SINGLETON_MAX
  })

  // ── 小泳道并排打包 ────────────────────────────────────────
  // 这是纯几何打包（next-fit）：每个小泳道宽度 = 成员数 × 列宽，
  // 一行排满 maxRight 就换行。不改数据、不改父子关系，只改落点。
  {
    const SMALL_W = NODE_W + GAP_X
    const perRow = Math.max(2, Math.floor((maxRight || SMALL_W * 4) / SMALL_W))
    let packX = 0
    let packRow = 0
    let packTop = null
    lanes.forEach((lane) => {
      if (!lane.singleton) return
      if (packTop === null) packTop = cursorY
      if (packX >= perRow) { packX = 0; packRow += 1 }
      const baseX = packX * SMALL_W
      const baseY = packTop + packRow * GAP_Y
      lane.members.forEach((id, i) => {
        pos[id] = { x: baseX + i * SMALL_W, y: baseY, depth: 0 }
      })
      lane.top = baseY
      lane.bottom = baseY + NODE_H
      lane.x0 = baseX
      lane.x1 = baseX + NODE_W
      packX += 1
      if (baseY + NODE_H > cursorY) cursorY = baseY + NODE_H
    })
    if (packTop !== null) cursorY += LANE_GAP
  }

  // ── 纵向落点：只保留大泳道的高度累加 ────────────────────────
  // （上面已把小泳道压缩到几行里，这里不再为它们各留一整行）
  lanes.forEach((lane) => {
    if (lane.singleton) return
    lane.members.forEach((id) => {
      if (pos[id] && pos[id].y + NODE_H > cursorY) cursorY = pos[id].y + NODE_H
    })
  })

  // 兜底：任何没排上的节点放到最右下，绝不丢失
  let fallbackX = maxRight + 80
  nodes.forEach((n) => {
    if (!pos[n.id]) { pos[n.id] = { x: fallbackX, y: cursorY, depth: 0, orphan: true }; cursorY += GAP_Y }
  })

  return { pos, lanes, maxRight }
}

function rollup(nodes, edges) {
  const kids = {}
  edges.filter((e) => e.kind === 'parent_of').forEach((e) => { (kids[e.src] ||= []).push(e.dst) })
  const byId = {}
  nodes.forEach((n) => { byId[n.id] = n })
  const memo = {}
  const walk = (id, seen) => {
    if (memo[id]) return memo[id]
    if (seen.has(id)) return { total: 0, done: 0 }
    seen.add(id)
    let total = 0, done = 0
    ;(kids[id] || []).forEach((c) => {
      total += 1
      const n = byId[c]
      if (n && st(n.status).done) done += 1
      const sub = walk(c, seen)
      total += sub.total
      done += sub.done
    })
    seen.delete(id)
    memo[id] = { total, done }
    return memo[id]
  }
  const out = {}
  nodes.forEach((n) => { out[n.id] = walk(n.id, new Set()) })
  return out
}

// 给节点编号：#01 按"树的阅读顺序"（深度优先），这样编号本身就是进度线索
function numberNodes(nodes, edges) {
  const kids = {}
  edges.filter((e) => e.kind === 'parent_of').forEach((e) => { (kids[e.src] ||= []).push(e.dst) })
  const hasParent = new Set(edges.filter((e) => e.kind === 'parent_of').map((e) => e.dst))
  const seq = {}
  let i = 0
  const seen = new Set()
  const walk = (id) => {
    if (seen.has(id)) return
    seen.add(id)
    seq[id] = ++i
    ;(kids[id] || []).forEach(walk)
  }
  nodes.filter((n) => !hasParent.has(n.id)).sort((a, b) =>
    String(a.created_at || '').localeCompare(String(b.created_at || ''))).forEach((n) => walk(n.id))
  nodes.forEach((n) => { if (!seen.has(n.id)) walk(n.id) })
  const out = {}
  Object.keys(seq).forEach((k) => { out[k] = '#' + String(seq[k]).padStart(2, '0') })
  return out
}

// ── 写操作 ────────────────────────────────────────────────
async function api(method, path, body) {
  const r = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
  })
  const txt = await r.text()
  let j = null
  try { j = JSON.parse(txt) } catch { /* 非 JSON */ }
  if (!r.ok) throw new Error((j && j.error) || ('HTTP ' + r.status))
  return j
}

const THEME_KEY = 'tg.theme.v1'

export default function App() {
  const [raw, setRaw] = useState(null)
  const [err, setErr] = useState(null)
  const [toast, setToast] = useState(null)
  const [view, setView] = useState('timeline')   // timeline | tree
  const [collapsed, setCollapsed] = useState(() => new Set())
  const [lastAt, setLastAt] = useState(null)
  const [nodes, setNodes, onNodesChange] = useNodesState([])
  const [edges, setEdges, onEdgesChange] = useEdgesState([])
  const [pickedId, setPickedId] = useState(null)
  const [menu, setMenu] = useState(null)        // 卡片右键菜单 {id,x,y}
  const [busySave, setBusySave] = useState(false)

  // 白底 / 黑底：记忆上次选择，刷新不回跳
  // 默认白底：黑底看久了累（主人 2026-10-04 要求）。深色仍可切，选择记在 localStorage。
  const [theme, setTheme] = useState(() => {
    try { return localStorage.getItem(THEME_KEY) || 'light' } catch { return 'light' }
  })
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme)
    try { localStorage.setItem(THEME_KEY, theme) } catch { /* 隐私模式 */ }
  }, [theme])

  // ⚠️ rf 必须声明在**所有用到它的 useCallback/useEffect 之前**。
  // 早先它写在 relayout 之后，而 relayout 的依赖数组里读了 rf →
  // 触发 TDZ，运行时报 "Cannot access 'G' before initialization"，
  // 整个 bundle 挂掉、页面全白（构建不会报错，只有真浏览器里才看得见）。
  const [rf, setRf] = useState(null)
  const seeded = useRef(false)

  const say = useCallback((m, bad) => {
    setToast({ m, bad: !!bad })
    setTimeout(() => setToast(null), 2600)
  }, [])

  const load = useCallback(async () => {
    try {
      const r = await fetch('./api/graph', { cache: 'no-store' })
      if (!r.ok) throw new Error('HTTP ' + r.status)
      setRaw(await r.json())
      setErr(null)
      setLastAt(new Date().toLocaleTimeString('zh-CN'))
    } catch (e) { setErr(String(e.message || e)) }
  }, [])

  useEffect(() => { load(); const t = setInterval(load, 4000); return () => clearInterval(t) }, [load])

  // 自动更新状态：上次矿工跑的结果（显示在左下角）
  const [miner, setMiner] = useState(null)
  useEffect(() => {
    const f = async () => {
      try {
        const r = await fetch('./api/miner/state', { cache: 'no-store' })
        if (r.ok) setMiner(await r.json())
      } catch { /* 没有就算了 */ }
    }
    f(); const t = setInterval(f, 20000); return () => clearInterval(t)
  }, [])

  // ★ 会话实时感知（2026-10-08）：观察者每分钟把"哪个 AI 会话在跑、跑到哪"写进库，
  //   这里每 15 秒读一次。**只读事实** —— 它不建卡、不改状态，那是人的事。
  const [sessions, setSessions] = useState([])
  const [sessOpen, setSessOpen] = useState(false)
  useEffect(() => {
    const f = async () => {
      try {
        const r = await fetch('./api/sessions?live=1&limit=30', { cache: 'no-store' })
        if (r.ok) {
          const j = await r.json()
          setSessions(j.sessions || [])
        }
      } catch { /* 观察者没跑就算了 */ }
    }
    f(); const t = setInterval(f, 15000); return () => clearInterval(t)
  }, [])

  const kidsMap = useMemo(() => {
    const m = {}
    ;(raw?.edges || []).filter((e) => e.kind === 'parent_of').forEach((e) => { (m[e.src] ||= []).push(e.dst) })
    return m
  }, [raw])

  const visibleNodes = useMemo(() => {
    if (!raw) return []
    const hidden = new Set()
    const hideDesc = (id, guard) => {
      if (guard.has(id)) return
      guard.add(id)
      ;(kidsMap[id] || []).forEach((c) => { hidden.add(c); hideDesc(c, guard) })
    }
    collapsed.forEach((id) => hideDesc(id, new Set()))
    return raw.nodes.filter((n) => !hidden.has(n.id))
  }, [raw, kidsMap, collapsed])

  // 布局结果（含泳道框的位置，要在画布上画出来）
  const lay = useMemo(() => {
    if (!raw || !visibleNodes.length) return { pos: {}, lanes: [] }
    const vis = new Set(visibleNodes.map((n) => n.id))
    return layout(visibleNodes, raw.edges.filter((e) => vis.has(e.src) && vis.has(e.dst)))
  }, [raw, visibleNodes])

  // ⚠️ 依赖数组里只放**声明在它上面**的东西。早先这里放了下面的 seqOf，触发 TDZ，
  //    构建是绿的、浏览器里整页白（Cannot access 'X' before initialization）。
  //    所以这两个计算式必须留在 posNorm / laneBoxes 之前。
  const roll = useMemo(() => (raw ? rollup(raw.nodes, raw.edges) : {}), [raw])
  const seqOf = useMemo(() => (raw ? numberNodes(raw.nodes, raw.edges) : {}), [raw])

  // 树视图：真正分叉的组织架构（保留，主人想对照时用）
  const treeLay = useMemo(() => {
    if (!raw || !visibleNodes.length) return {}
    const vis = new Set(visibleNodes.map((n) => n.id))
    const prec = raw.edges.filter((e) => e.kind === 'parent_of' && vis.has(e.src) && vis.has(e.dst))
    const kids = {}
    prec.forEach((e) => { (kids[e.src] ||= []).push(e.dst) })
    const hasPar = new Set(prec.map((e) => e.dst))
    const cursor = { x: 0, y: 0 }
    const out = {}
    const width = {}
    const measure = (id, guard) => {
      if (guard.has(id)) return 1
      guard.add(id)
      const ks = kids[id] || []
      const w = ks.length ? ks.reduce((s, k) => s + measure(k, guard), 0) : 1
      width[id] = w
      return w
    }
    const place = (id, x0, y, guard) => {
      if (guard.has(id)) return
      guard.add(id)
      const w = width[id] || 1
      out[id] = { x: x0 + (w - 1) * (NODE_W + 26) / 2, y }
      let cx = x0
      ;(kids[id] || []).forEach((k) => { place(k, cx, y + GAP_Y, guard); cx += (width[k] || 1) })
    }
    let rootX = 0
    visibleNodes.filter((n) => !hasPar.has(n.id)).forEach((r) => {
      measure(r.id, new Set())
      place(r.id, rootX, 0, new Set())
      rootX += (width[r.id] || 1)
    })
    return out
  }, [raw, visibleNodes])

  const norm = useMemo(() => {
    const src = view === 'tree' ? treeLay : lay.pos
    const xs = Object.values(src).map((p) => p.x)
    const ys = Object.values(src).map((p) => p.y)
    if (!xs.length) return { pos: {}, dx: 0, dy: 0 }
    return { pos: src, dx: Math.min(...xs) - 40, dy: Math.min(...ys) - 40 }
  }, [lay, treeLay, view])

  const posNorm = useMemo(() => {
    const out = {}
    Object.keys(norm.pos).forEach((k) => {
      out[k] = { x: norm.pos[k].x - norm.dx, y: norm.pos[k].y - norm.dy }
    })
    return out
  }, [norm])

  const dragged = useRef({})
  const busy = useRef(false)
  const pendingFocus = useRef(null)   // ★ 建完新任务后要居中到它

  // 泳道背景框（时间轴视图才有）
  const laneBoxes = useMemo(() => {
    if (view !== 'timeline') return []
    return lay.lanes.map((l) => ({
      id: 'lane-' + l.root,
      x: 0 - norm.dx - 22,
      y: l.top - norm.dy - 22,
      w: (l.x1 - l.x0) + 44 + 22,
      h: (l.bottom - l.top) + 44,
      label: l.members.length,
    }))
  }, [lay, norm, view])

  // 时间刻度：每条泳道左侧标"起点 / 第1步 / 第2步…"—— 横轴读作时间
  const ticks = useMemo(() => {
    if (view !== 'timeline') return []
    const out = []
    lay.lanes.forEach((l) => {
      const n = l.layers || 1
      for (let d = 0; d < n; d++) {
        out.push({
          id: `tick-${l.root}-${d}`,
          x: -46 - TICK_W + 46 - norm.dx - 246,
          y: l.top + d * GAP_Y + NODE_H / 2 - 15 - norm.dy,
          text: d === 0 ? '起点 · 目标' : `第 ${d} 步`,
          faint: d > 0,
        })
      }
    })
    return out
  }, [lay, norm, view])

  useEffect(() => {
    if (!raw) return
    const visible = visibleNodes
    const visIds = new Set(visible.map((n) => n.id))

    const ns = visible.map((n) => {
      const r = roll[n.id] || { total: 0, done: 0 }
      const isGoal = view === 'timeline' && lay.lanes.some((l) => l.root === n.id)
      const p = posNorm[n.id] || { x: 0, y: 0 }
      const s = st(n.status)
      return {
        id: n.id,
        type: isGoal ? 'goal' : 'task',
        position: dragged.current[n.id] || p,
        // ⚠️ 鱼头卡必须压在任务卡**下面**（2026-10-05 实测）：
        //    鱼头比任务卡宽，会把下面一行的卡片盖住并**吃掉它们的拖动**
        //    （elementFromPoint 命中的是 .tg-lane-goal，任务卡拖不动）。
        //    任务卡 z=20，鱼头 z=10，装饰框 z=-1。
        zIndex: isGoal ? 10 : 20,
        // ★ 显式写 draggable（不能只靠 ReactFlow 的 nodesDraggable）。
        //   @xyflow/react 12.11 的 selectedAndDraggable 判定是
        //   `n.selected && (n.draggable || nodesDraggable)` —— 节点**必须先被选中**。
        //   只给组件加 nodesDraggable、节点上不写，拖动会在第一次 mousedown 时
        //   被当成"选中"这一步吃掉，表现就是**卡片完全拖不动**（2026-10-05 实测：
        //   pointerdown/mousemove 全部到达，就是位置不变）。
        draggable: !isGoal,
        selectable: true,
        data: {
          id: n.id, seq: seqOf[n.id] || '', label: n.title, status: n.status,
          priority: n.priority, progress: n.progress || 0,
          is_focus: !!n.is_focus, pending: !!n.pending,
          children_total: r.total, children_done: r.done,
          has_kids: (kidsMap[n.id] || []).length > 0,
          collapsed: collapsed.has(n.id),
          layer: (lay.pos[n.id] && lay.pos[n.id].depth) || 0,
          live: !!s.live && !s.done,
          // 鱼头卡专用
          done_n: r.done, total_n: r.total,
          done_pct: r.total ? (r.done / r.total) * 100 : (s.done ? 100 : 0),
        },
      }
    })

    // 泳道框与刻度用独立节点画，位置也走 React Flow，才能跟着一起缩放/平移
    const deco = []
    laneBoxes.forEach((b) => {
      deco.push({
        id: b.id, type: 'default', position: { x: b.x, y: b.y },
        data: { label: '' }, draggable: false, selectable: false, connectable: false,
        style: {
          width: b.w, height: b.h, background: 'var(--lane)', borderRadius: 12,
          border: '1px solid var(--lane-line)', zIndex: -1, pointerEvents: 'none',
        },
        zIndex: -1,
      })
    })
    ticks.forEach((t) => {
      deco.push({
        id: t.id, type: 'tick', position: { x: t.x, y: t.y },
        data: { text: t.text, faint: t.faint },
        draggable: false, selectable: false, connectable: false, zIndex: -1,
      })
    })

    const es = raw.edges
      .filter((e) => visIds.has(e.src) && visIds.has(e.dst))
      .map((e) => {
        const k = EDGE_KIND[e.kind] || { label: e.kind, color: '#94a3b8', dash: '4 4', w: 1.5 }
        const isPrec = e.kind === 'parent_of' || e.kind === 'depends_on'
        const sameRow = lay.pos[e.src] && lay.pos[e.dst]
          && lay.pos[e.src].depth === lay.pos[e.dst].depth
        // 同层之间用直线（鱼骨的右边→左边），上下层用折线
        const type = isPrec ? (sameRow ? 'straight' : 'smoothstep') : 'straight'
        return {
          id: e.id,
          source: e.src, target: e.dst,
          sourceHandle: sameRow ? 'r' : undefined,
          targetHandle: sameRow ? 'l' : undefined,
          type, zIndex: isPrec ? 0 : 10,
          label: k.label || undefined,
          labelStyle: { fill: k.color, fontSize: 11, fontWeight: 600 },
          labelBgStyle: { fill: 'var(--bg)', fillOpacity: 0.9 },
          style: { stroke: k.color, strokeWidth: k.w, strokeDasharray: k.dash || undefined },
          markerEnd: { type: MarkerType.ArrowClosed, color: k.color, width: 14, height: 14 },
        }
      })

    const all = deco.concat(ns)

    if (busy.current) {
      setNodes((prev) => prev.map((old) => {
        const fresh = ns.find((x) => x.id === old.id)
        return fresh ? { ...old, data: fresh.data } : old
      }))
      setEdges(es)
      return
    }

    const merged = all.map((x) => (dragged.current[x.id] ? { ...x, position: dragged.current[x.id] } : x))
    setNodes(merged)
    setEdges(es)

    // 刚建了任务 → 居中过去，让主人立刻看到
    if (pendingFocus.current) {
      const id = pendingFocus.current
      pendingFocus.current = null
      const p = dragged.current[id] || posNorm[id]
      if (p && rf) setTimeout(() => rf.setCenter(p.x + NODE_W / 2, p.y + NODE_H / 2, { zoom: 1, duration: 400 }), 60)
      setPickedId(id)
    }
  }, [raw, visibleNodes, posNorm, roll, kidsMap, collapsed, seqOf, setNodes, setEdges,
      view, lay, laneBoxes, ticks, rf])

  // 磁性吸附：松手后把卡片吸回布局用的网格（列距 326 = NODE_W+GAP_X，行距 138 = GAP_Y）。
  // 主人 2026-10-04 要求「每一个卡片要有磁性的自动对齐」。
  // 吸的是**绝对网格**（不是相对上次位置），所以拖过的卡最终会跟自动布局的卡对齐 ——
  // 这正是"磁性"的用意：看起来连成一张表，而不是各自漂着。
  const SNAP_X = NODE_W + GAP_X   // 326
  const SNAP_Y = GAP_Y            // 138
  const onNodeDragStop = useCallback((_, n) => {
    // 泳道底/刻度这些辅助节点不吸附（它们本来就不在网格上）
    const isAux = n.id.startsWith('lane-') || n.id.startsWith('tick-')
    const snapped = isAux
      ? { x: n.position.x, y: n.position.y }
      : { x: Math.round(n.position.x / SNAP_X) * SNAP_X,
          y: Math.round(n.position.y / SNAP_Y) * SNAP_Y }
    dragged.current[n.id] = snapped
    setNodes((prev) => prev.map((m) => (m.id === n.id ? { ...m, position: snapped } : m)))
  }, [setNodes])

  const relayout = useCallback(() => {
    dragged.current = {}
    setNodes((prev) => prev.map((n) => (
      n.id.startsWith('lane-') || n.id.startsWith('tick-')
        ? n
        : { ...n, position: posNorm[n.id] || n.position }
    )))
    setTimeout(() => fit(0.5), 80)
    say('已按时间轴重排 —— 你手动拖过的位置已归位')
  }, [posNorm, setNodes, rf, say])

  const fit = useCallback((z) => {
    if (!rf) return
    // 缩放下限 0.4：**宁可看不全，也要看得清**。
    // 实测（2026-10-05）试过放开到 0.12：fitView 立刻缩到 0.18，卡片 46×21px，
    // 比卡在 0.4 更糊。所以下限不是病根 —— **布局太散**才是。
    // 真正的解法是把画布排得更紧凑（见 layout 的 COL_STEP/ROW_STEP），
    // 让「全放下」和「看得清」在 0.4 以上同时成立。这一行不要再动。
    rf.fitView({ padding: 0.08, duration: 300, minZoom: z === undefined ? 0.4 : z })
  }, [rf])

  useEffect(() => {
    if (rf && nodes.length && !seeded.current) {
      seeded.current = true
      fit()
    }
  }, [rf, nodes.length, fit])

  // 切视图时重新 fit，否则新布局可能整块跑到视口外。
  // ⚠️ 这里不许动 seeded.current —— 它归"首屏只 fit 一次"用；早先这里把它设回 true，
  //    结果首屏 fit 被抑制，页面停在默认 zoom 1，时间轴宽到屏幕外（实测 zoom 只有 0.33→看不清）。
  useEffect(() => {
    dragged.current = {}
    setTimeout(() => fit(), 120)
  }, [view, rf, fit])

  const onNodeClick = useCallback((_, n) => {
    if (n.id.startsWith('lane-') || n.id.startsWith('tick-')) return
    setPickedId(n.id); setMenu(null)
  }, [])

  // 右键 → 菜单
  const onNodeContextMenu = useCallback((e, n) => {
    if (n.id.startsWith('lane-') || n.id.startsWith('tick-')) return
    e.preventDefault()
    setMenu({ id: n.id, x: e.clientX, y: e.clientY })
  }, [])

  const picked = useMemo(
    () => (pickedId && raw ? raw.nodes.find((x) => x.id === pickedId) || null : null),
    [pickedId, raw],
  )

  const livePos = useCallback((id) => {
    const n = nodes.find((x) => x.id === id)
    return n?.position || dragged.current[id] || posNorm[id] || null
  }, [nodes, posNorm])

  const detail = useMemo(() => {
    if (!picked || !raw) return null
    const kids = raw.edges.filter((e) => e.kind === 'parent_of' && e.src === picked.id)
      .map((e) => raw.nodes.find((n) => n.id === e.dst)).filter(Boolean)
    const others = raw.edges.filter((e) => e.src === picked.id || e.dst === picked.id)
      .filter((e) => e.kind !== 'parent_of')
      .map((e) => {
        const other = raw.nodes.find((n) => n.id === (e.src === picked.id ? e.dst : e.src))
        return { eid: e.id, kind: e.kind, dir: e.src === picked.id ? '→' : '←',
                 other: other?.title || '?', otherId: other?.id, note: e.note }
      })
    const r = roll[picked.id] || { total: 0, done: 0 }
    const pe = raw.edges.find((e) => e.kind === 'parent_of' && e.dst === picked.id)
    const parent = pe ? raw.nodes.find((n) => n.id === pe.src) || null : null
    return { kids, others, roll: r, parent }
  }, [picked, raw, roll])

  const stats = useMemo(() => {
    if (!raw) return null
    const c = {}
    raw.nodes.forEach((n) => { const k = canon(n.status); c[k] = (c[k] || 0) + 1 })
    const done = raw.nodes.filter((n) => st(n.status).done).length
    const live = raw.nodes.filter((n) => st(n.status).live && !st(n.status).done).length
    const blocked = raw.nodes.filter((n) => canon(n.status) === 'BLOCKED').length
    const hot = raw.nodes.filter((n) => n.priority === 'P0' && !st(n.status).done).length
    const pend = raw.nodes.filter((n) => n.pending).length
    let totalP = 0
    raw.nodes.forEach((n) => { totalP += (n.progress || 0) })
    const avg = raw.nodes.length ? Math.round(totalP / raw.nodes.length) : 0
    // 卡住的排前面：一眼看到"哪里封口了"
    const stuck = raw.nodes.filter((n) => canon(n.status) === 'BLOCKED')
      .slice(0, 6).map((n) => seqOf[n.id] + ' ' + n.title)
    const liveList = raw.nodes.filter((n) => st(n.status).live && !st(n.status).done)
      .slice(0, 6).map((n) => seqOf[n.id] + ' ' + n.title)
    return { c, done, total: raw.nodes.length, blocked, hot, pend, avg, live, stuck, liveList,
             lanes: lay.lanes.length }
  }, [raw, lay, seqOf])

  const centerOn = useCallback((id) => {
    const p = livePos(id)
    if (p && rf) rf.setCenter(p.x + NODE_W / 2, p.y + NODE_H / 2, { zoom: 1, duration: 400 })
  }, [livePos, rf])

  const focusJump = useCallback(() => {
    const f = raw?.nodes.find((n) => n.is_focus)
    if (f) { setPickedId(f.id); centerOn(f.id) }
    else say('这条图里还没有设焦点', true)
  }, [raw, centerOn, say])

  const toggleFold = useCallback((id) => {
    setCollapsed((prev) => {
      const nx = new Set(prev)
      if (nx.has(id)) nx.delete(id); else nx.add(id)
      return nx
    })
  }, [])

  // ── 写操作包装 ─────────────────────────────────────────
  const wrap = useCallback(async (fn, okMsg) => {
    setBusySave(true)
    try { await fn(); await load(); if (okMsg) say(okMsg) }
    catch (e) { say('失败：' + e.message, true) }
    finally { setBusySave(false); setMenu(null) }
  }, [load, say])

  const doCreate = useCallback((parentId) => wrap(async () => {
    const r = await api('POST', '/api/nodes', {
      title: '新任务', status: 'pending', priority: 'P2',
      category: parentId ? undefined : '本次会话',
      progress: 0,
    })
    if (parentId && r?.id) {
      await api('POST', '/api/edges', { src: parentId, dst: r.id, kind: 'parent_of' })
    }
    pendingFocus.current = r.id
  }, parentId ? '已新建子任务' : '已新建目标（新泳道）'), [wrap])

  const doDelete = useCallback((id) => {
    const n = raw?.nodes.find((x) => x.id === id)
    if (!window.confirm(`删除「${n?.title || id}」？（软删除，可恢复）`)) return
    wrap(() => api('DELETE', '/api/nodes/' + id), '已删除')
    setPickedId(null)
  }, [wrap, raw])

  const doFocus = useCallback((id) => wrap(() => api('POST', '/api/focus', { id }), '已设为焦点'), [wrap])
  const doConfirm = useCallback((id) => wrap(() => api('POST', `/api/drafts/${id}/adopt`), '已接受这条提议'), [wrap])
  const doReject = useCallback((id) => wrap(() => api('POST', `/api/drafts/${id}/reject`), '已拒绝'), [wrap])

  const doSave = useCallback((id, patch) => wrap(
    () => api('PUT', '/api/nodes/' + id, patch), '已保存'), [wrap])

  const doSetParent = useCallback((childId, newParentId) => wrap(async () => {
    // 先删掉旧的 parent_of，再建新的（后端 edges 无 PATCH，走删+建）
    const old = raw.edges.filter((e) => e.kind === 'parent_of' && e.dst === childId)
    for (const e of old) await api('DELETE', '/api/edges/' + e.id)
    if (newParentId) await api('POST', '/api/edges', { src: newParentId, dst: childId, kind: 'parent_of' })
  }, '父任务已改'), [wrap, raw])

  // 解绑一条非父子关系（"其他关系"那一栏右侧的 ×）
  const doUnlink = useCallback((eid) => wrap(
    () => api('DELETE', '/api/edges/' + eid), '已解除关系'), [wrap])

  const runMiner = useCallback(() => wrap(async () => {
    const r = await api('POST', '/api/miner/run', { hours: 72 })
    say(`矿工扫了 ${r.scanned} 份会话，提出 ${r.created} 条`)
  }), [wrap, say])

  return (
    <FoldCtx.Provider value={toggleFold}>
    <div className="tg-wrap">
      <header className="tg-top">
        <b className="tg-logo">任务图谱</b>

        <span className="tg-seg" title="时间轴＝按先后读（推荐）；结构树＝按父子分叉读">
          <button className={view === 'timeline' ? 'on' : ''} onClick={() => setView('timeline')}>⏱ 时间轴</button>
          <button className={view === 'tree' ? 'on' : ''} onClick={() => setView('tree')}>🌳 结构树</button>
        </span>

        {stats && (
          <>
            <span className="tg-vsep" />
            <div className="tg-stat">
              <span className="tg-kpi" title="已完成 / 总数">
                <b>{stats.done}</b><i>/ {stats.total}</i><em>已完成</em>
              </span>
              <div className="tg-overall" title={`平均进度 ${stats.avg}%`}>
                <i style={{ width: stats.avg + '%' }} />
              </div>
              <span className="tg-kpi sm"><b>{stats.avg}%</b><em>总进度</em></span>
              <span className="tg-kpi sm" title="图里的鱼骨条数（＝目标数）">
                <b>{stats.lanes}</b><em>条鱼骨</em>
              </span>
              {stats.live > 0 && <span className="tg-kpi sm"><b>{stats.live}</b><em>进行中</em></span>}
              {stats.blocked > 0 && <span className="tg-kpi sm bad"><b>{stats.blocked}</b><em>卡住</em></span>}
              {stats.hot > 0 && <span className="tg-kpi sm hot"><b>{stats.hot}</b><em>P0未完成</em></span>}
              {stats.pend > 0 && <span className="tg-kpi sm pend"><b>{stats.pend}</b><em>待确认</em></span>}
            </div>
          </>
        )}

        <span className="tg-right">
          <button className="tg-btn prim" onClick={() => doCreate(null)}>＋ 新建目标</button>
          <button className="tg-btn" onClick={focusJump}>★ 焦点</button>
          {sessions.length > 0 && (
            <button className={'tg-btn' + (sessOpen ? ' on' : '')}
                    onClick={() => setSessOpen((v) => !v)}
                    title="观察者看到：此刻有哪些 AI 会话在跑">
              🖥 {sessions.length} 个会话
            </button>
          )}
          <button className="tg-btn" onClick={fit} title="缩放到刚好装下全部">⤢ 适应</button>
          <button className="tg-btn" onClick={relayout} title="清掉手动拖动，按时间轴重新排">重排</button>
          <button className="tg-btn" onClick={runMiner} disabled={busySave}
                  title="扫最近的会话记录，把发现的新任务提成待确认卡">⟳ 扫描会话</button>
          {/* 主题切换做成两格分段控件：一眼看出当前在哪一档（主人 2026-10-05
              「这个黑白色应该是要可以调整的吧」—— 单按钮看不出当前状态）。 */}
          <div className="tg-seg" title="白底 / 黑底（会记住你的选择）">
            <button className={theme === 'light' ? 'on' : ''}
                    onClick={() => setTheme('light')}>☀ 白底</button>
            <button className={theme === 'dark' ? 'on' : ''}
                    onClick={() => setTheme('dark')}>🌙 黑底</button>
          </div>
          <span className="tg-dim">
            {err ? <b style={{ color: 'var(--bad)' }}>离线：{err}</b> : `已同步 ${lastAt || ''}`}
          </span>
        </span>
      </header>

      <div className="tg-canvas">
        <ReactFlow
          nodes={nodes} edges={edges}
          onNodesChange={onNodesChange} onEdgesChange={onEdgesChange}
          nodeTypes={nodeTypes} onNodeClick={onNodeClick}
          onNodeContextMenu={onNodeContextMenu}
          onPaneClick={() => setMenu(null)}
          onNodeDragStop={onNodeDragStop}
          onMoveStart={() => { busy.current = true }}
          onMoveEnd={() => { busy.current = false }}
          onInit={setRf}
          minZoom={0.06} maxZoom={2.2} fitView
          nodesDraggable
          defaultEdgeOptions={{ type: 'smoothstep' }}
          proOptions={{ hideAttribution: true }}
        >
          <Background gap={22} size={1} color="var(--grid)" />
          <Controls showInteractive={false} />
          <MiniMap pannable zoomable style={{ width: 168, height: 112 }}
            maskColor={theme === 'dark' ? '#0b1220aa' : '#f7f9fcaa'}
            nodeStrokeWidth={0} nodeBorderRadius={3}
            nodeColor={(n) => (n.data && n.data.status ? st(n.data.status).color : 'transparent')} />
        </ReactFlow>

        {/* 图例：告诉人这片图上颜色/线型是什么意思（原来完全没有） */}
        <div className="tg-legend">
          <span className="tg-lg-h">读法</span>
          <span><i style={{ background: '#16a34a' }} />绿 = 已完成（划线）</span>
          <span><i style={{ background: '#2563eb' }} />蓝 = 正在跑（会呼吸）</span>
          <span><i style={{ background: '#ef4444' }} />红 = 卡住，需处理</span>
          <span><i style={{ background: '#facc15' }} />★ = 当前焦点</span>
          <span className="tg-lg-h" style={{ marginTop: 2 }}>深浅（越亮越要紧）</span>
          <span><i style={{ background: '#f59e0b' }} />最亮 = 正在做 / 卡住 / 待确认</span>
          <span><i style={{ background: '#93c5fd' }} />次亮 = 已规划，排队等开工</span>
          <span><i style={{ background: '#cbd5e1' }} />暗 = 收件箱，还没定</span>
          <span><i style={{ background: '#e2e8f0' }} />最暗 = 已完成，退到背景</span>
          <span className="tg-lg-h" style={{ marginTop: 2 }}>连线</span>
          <span><i style={{ background: '#64748b' }} />实线 = 先后 / 父子</span>
          <span><i style={{ background: '#3b82f6' }} />蓝虚线 = 依赖</span>
          <span><i style={{ background: '#ef4444' }} />红点线 = 阻塞</span>
        </div>

        {/* 卡片右键菜单 */}
        {menu && (
          <div className="tg-menu" style={{ left: menu.x, top: menu.y }} onClick={(e) => e.stopPropagation()}>
            <button onClick={() => doCreate(menu.id)}>＋ 新建子任务（开新分支）</button>
            <button onClick={() => { setPickedId(menu.id); centerOn(menu.id); setMenu(null) }}>✎ 编辑</button>
            <button onClick={() => doFocus(menu.id)}>★ 设为当前焦点</button>
            <hr />
            <button className="danger" onClick={() => doDelete(menu.id)}>🗑 删除</button>
          </div>
        )}

        {picked && detail && (
          <Editor
            key={picked.id}
            node={picked} detail={detail} allNodes={raw.nodes}
            seq={seqOf[picked.id] || ''}
            busy={busySave}
            onClose={() => setPickedId(null)}
            onSave={doSave} onDelete={doDelete} onFocus={doFocus}
            onParent={doSetParent} onUnlink={doUnlink}
            onPick={(id) => { setPickedId(id); centerOn(id) }}
            onConfirm={doConfirm} onReject={doReject}
          />
        )}

        {toast && <div className={'tg-toast' + (toast.bad ? ' bad' : '')}>{toast.m}</div>}

        {/* ★ 会话面板（2026-10-08）：观察者看到的事实。
            它回答主人的那个问题 ——「我开个新对话，算不算新任务？」
            面板给出的判据是明摆着的：同一工作区 + 标题像 = 同一件事的继续。 */}
        {sessOpen && (
          <div className="tg-sess">
            <div className="tg-sess-h">
              <b>🖥 此刻在跑的 AI 会话</b>
              <span className="tg-dim">观察者每分钟扫一次，不花 token</span>
              <button className="tg-x" onClick={() => setSessOpen(false)}>×</button>
            </div>
            {sessions.length === 0 && <div className="tg-dim" style={{ padding: 10 }}>
              没看到活跃会话（观察者可能没在跑）
            </div>}
            {sessions.map((s) => (
              <div key={s.session_id} className={'tg-sess-row' + (s.new_candidate ? ' new' : '')}>
                <div className="tg-sess-t">
                  {s.likely_node
                    ? <span className="tg-tag ok">↳ 接着做</span>
                    : s.new_candidate
                      ? <span className="tg-tag warn">✦ 像新任务</span>
                      : <span className="tg-tag">·</span>}
                  <span className="tg-sess-name" title={s.title}>{s.title || '(未命名)'}</span>
                </div>
                <div className="tg-sess-m">
                  第 {s.last_turn} 轮
                  {s.todos_total > 0 && <> · 待办 {s.todos_done}/{s.todos_total}</>}
                  {s.cwd && <span className="tg-dim" title={s.cwd}>
                    {' · '}{String(s.cwd).split('\\').pop()}
                  </span>}
                </div>
                {s.todos_total > 0 && (
                  <div className="tg-pbar" style={{ marginTop: 3 }}>
                    <i style={{ width: (s.todos_done / s.todos_total) * 100 + '%' }} />
                  </div>
                )}
              </div>
            ))}
            <div className="tg-sess-f">
              「像新任务」只是提示 —— 要不要建卡由你定（AI 提议一律等人点头）
            </div>
          </div>
        )}

        {/* 左下角状态条：把"哪里卡住 / 哪里在跑"直接写成字，不用去图上找 */}
        <div className="tg-status">
          {stats && stats.blocked > 0 && (
            <span title={stats.stuck.join(' / ')} style={{ color: 'var(--bad)' }}>
              ⛔ 卡住 {stats.blocked}：{stats.stuck[0] || ''}
            </span>
          )}
          {stats && stats.liveList.length > 0 && (
            <span title={stats.liveList.join(' / ')}>
              ▶ 在跑：{stats.liveList[0] || ''}
            </span>
          )}
          <span>
            🤖 {miner?.at ? `${miner.at} 扫 ${miner.scanned} 份 · 提出 ${miner.created} 条` : '自动更新未运行'}
          </span>
        </div>
      </div>
    </div>
    </FoldCtx.Provider>
  )
}

// ── 详情 / 编辑面板 ────────────────────────────────────────
function Editor({ node, detail, allNodes, seq, busy, onClose, onSave, onDelete, onFocus,
                  onParent, onUnlink, onPick, onConfirm, onReject }) {
  const [tab, setTab] = useState('edit')
  const [f, setF] = useState({
    title: node.title || '',
    body: node.body || '',
    status: node.status || 'pending',
    priority: node.priority || 'P2',
    progress: node.progress || 0,
    blocking_reason: node.blocking_reason || '',
  })
  const dirty = f.title !== (node.title || '')
    || f.body !== (node.body || '')
    || f.status !== (node.status || 'pending')
    || f.priority !== (node.priority || 'P2')
    || (f.progress || 0) !== (node.progress || 0)
    || f.blocking_reason !== (node.blocking_reason || '')

  const s = st(f.status)
  const save = () => onSave(node.id, { ...f, progress: Number(f.progress) || 0 })

  return (
    <aside className="tg-detail">
      <div className="tg-dhead">
        <span className="tg-num">{seq}</span>
        <span className="tg-dtitle">{node.title}</span>
        <button className="tg-x" onClick={onClose}>×</button>
      </div>

      <div className="tg-tabs">
        <button className={tab === 'edit' ? 'on' : ''} onClick={() => setTab('edit')}>编辑</button>
        <button className={tab === 'info' ? 'on' : ''} onClick={() => setTab('info')}>
          关系{detail.kids.length + detail.others.length ? ` ${detail.kids.length + detail.others.length}` : ''}
        </button>
      </div>

      {tab === 'edit' ? (
        <div className="tg-form">
          <label className="tg-f">
            <span>标题</span>
            <input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
          </label>

          <div className="tg-f2">
            <label className="tg-f">
              <span>状态</span>
              <select value={STATUS[f.status] ? f.status : (ALIAS[String(f.status).toLowerCase()] || 'INBOX')}
                      onChange={(e) => setF({ ...f, status: e.target.value })}>
                {STATUS_ORDER.map((k) => (
                  <option key={k} value={k}>{STATUS[k].label}</option>
                ))}
              </select>
            </label>
            <label className="tg-f">
              <span>优先级</span>
              <select value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })}>
                {Object.keys(PRIO).map((k) => <option key={k} value={k}>{PRIO[k].label}</option>)}
              </select>
            </label>
          </div>

          <label className="tg-f">
            <span>进度 <b>{f.progress}%</b></span>
            <input type="range" min="0" max="100" step="5" value={f.progress}
                   onChange={(e) => setF({ ...f, progress: e.target.value })} />
          </label>

          {String(f.status).toUpperCase() === 'BLOCKED' && (
            <label className="tg-f">
              <span>卡在哪</span>
              <input value={f.blocking_reason} placeholder="一句话说明卡住的原因"
                     onChange={(e) => setF({ ...f, blocking_reason: e.target.value })} />
            </label>
          )}

          <label className="tg-f">
            <span>描述 / 备注</span>
            <textarea rows="5" value={f.body} placeholder="这个任务要做什么、做到哪了"
                      onChange={(e) => setF({ ...f, body: e.target.value })} />
          </label>

          <label className="tg-f">
            <span>归属（父任务）—— 换父＝在时间轴上换一条鱼骨 / 换一层分支</span>
            <select value={detail.parent?.id || ''} onChange={(e) => onParent(node.id, e.target.value || null)}>
              <option value="">（无 — 它自己就是一条鱼骨的目标）</option>
              {allNodes.filter((n) => n.id !== node.id).map((n) => (
                <option key={n.id} value={n.id}>{n.title}</option>
              ))}
            </select>
          </label>

          <div className="tg-acts">
            <button className="tg-btn prim" disabled={!dirty || busy} onClick={save}>保存</button>
            <button className="tg-btn" disabled={busy} onClick={() => onFocus(node.id)}>★ 设为焦点</button>
            <button className="tg-btn danger" disabled={busy} onClick={() => onDelete(node.id)}>删除</button>
          </div>
          {dirty && <div className="tg-hint">有未保存的改动</div>}

          {node.pending ? (
            <div className="tg-ai">
              <div className="tg-sec">🤖 AI 提议（待确认）</div>
              {node.evidence && <p className="tg-ev">{node.evidence}</p>}
              <div className="tg-acts">
                <button className="tg-btn ok" disabled={busy} onClick={() => onConfirm(node.id)}>接受</button>
                <button className="tg-btn danger" disabled={busy} onClick={() => onReject(node.id)}>拒绝</button>
              </div>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="tg-form">
          <div className="tg-grid">
            <span className="tg-dim">编号</span><span>{node.id}</span>
            <span className="tg-dim">状态</span>
            <span><span className="tg-dot" style={{ background: s.color, marginRight: 5 }} />{s.label}</span>
            <span className="tg-dim">进度</span><span>{Math.round(node.progress || 0)}%</span>
            <span className="tg-dim">子任务</span><span>{detail.roll.done} / {detail.roll.total} 已完成</span>
            <span className="tg-dim">创建</span>
            <span>{node.created_at ? new Date(node.created_at).toLocaleString('zh-CN') : '—'}</span>
            <span className="tg-dim">更新</span>
            <span>{node.updated_at ? new Date(node.updated_at).toLocaleString('zh-CN') : '—'}</span>
            <span className="tg-dim">来源</span><span>{node.actor || 'human'}</span>
          </div>

          {node.blocking_reason ? (
            <>
              <div className="tg-sec" style={{ color: 'var(--bad)' }}>⛔ 卡在哪</div>
              <p className="tg-ev" style={{ borderLeftColor: 'var(--bad)' }}>{node.blocking_reason}</p>
            </>
          ) : null}

          {detail.parent && (
            <>
              <div className="tg-sec">上一层（时间轴的上一步）</div>
              <div className="tg-kid" onClick={() => onPick(detail.parent.id)}>
                <span className="tg-dot" style={{ background: st(detail.parent.status).color }} />
                <span className="tg-kid-t">↑ {detail.parent.title}</span>
                <span className="tg-dim">{st(detail.parent.status).label}</span>
              </div>
            </>
          )}

          {detail.kids.length > 0 && (
            <>
              <div className="tg-sec">下一步 / 分支（{detail.kids.length}）</div>
              {detail.kids.map((k) => (
                <div key={k.id} className="tg-kid" onClick={() => onPick(k.id)}>
                  <span className="tg-dot" style={{ background: st(k.status).color }} />
                  <span className="tg-kid-t">{k.title}</span>
                  <span className="tg-dim">{st(k.status).label}</span>
                </div>
              ))}
            </>
          )}

          {detail.others.length > 0 && (
            <>
              <div className="tg-sec">其他关系（{detail.others.length}）—— 右侧 × 可解除</div>
              {detail.others.map((o, i) => (
                <div key={i} className="tg-rel">
                  <b style={{ color: EDGE_KIND[o.kind]?.color }}>{EDGE_KIND[o.kind]?.label || o.kind}</b>
                  <span className="tg-dim">{o.dir}</span>
                  <span className="tg-kid-t" onClick={() => o.otherId && onPick(o.otherId)}>{o.other}</span>
                  <button className="tg-unlink" title="解除这条关系" disabled={busy}
                          onClick={(e) => { e.stopPropagation(); onUnlink(o.eid) }}>×</button>
                </div>
              ))}
            </>
          )}

          {node.evidence && (
            <>
              <div className="tg-sec">证据</div>
              <p className="tg-ev">{node.evidence}</p>
            </>
          )}

          {/* ★ 主人在 XMind 里写的备注（2026-10-08 新增）。
              只读 —— 它的源头是导图，画布上改会被下次「读回」覆盖，
              所以这里明说「在导图里改」，免得主人在两处改来改去。 */}
          {node.owner_notes ? (
            <>
              <div className="tg-sec">✍ 主人的备注（来自 XMind 导图）</div>
              <p className="tg-ev tg-own">{node.owner_notes}</p>
            </>
          ) : null}
        </div>
      )}
    </aside>
  )
}
