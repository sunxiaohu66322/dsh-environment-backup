/**
 * dsh-taskcenter-ui —— host 半：把 9134 任务图谱的项目 API 同源代理进 DSH webserver。
 *
 * 设计（修订版任务书第七节采纳的方案）：
 *   - 浏览器面板只 fetch 相对路径 /api/taskcenter/*（同源，天然无 CORS）；
 *   - 本半边把白名单请求转发到 127.0.0.1:9134 —— 9134 一行不改、一次不重启；
 *   - 上游地址写死在代码里（不接受外部输入），无 SSRF 面；
 *   - 上游不可达时回 502 + 明确错误，客户端按「陈旧数据」处理，绝不假装最新。
 *
 * 注册方式（2026-10-20 定案）照抄 @local/dsh-our-free-model（当前版本实测活先例）：
 *   ctx.inject(['webServer'], ...) 等 webServer 就绪 → server.register({kind:'prefix',...})。
 *   此前照 dsh-session-shift 用 ctx.connection.fetch.register —— 该 API 不进
 *   webserver 公开路由表，/api/taskcenter/* 一直 404 的根因（探针 P3 曾误报「注册完成」）。
 */
import http from 'node:http'
import { appendFileSync } from 'node:fs'

// [装载探针] 2026-10-20 临时诊断（主人授权方案A）。
//   P1=模块被 import；P2=apply 被调用；P3=webServer.register 完成。
//   appendFileSync 同步写、整体 try/catch —— 日志失败绝不阻断插件加载。
//   定位验收后整块删除（搜索「装载探针」）。
const __TC_LOG = 'I:\\DSHHome\\taskcenter-load.log'
function __tcMark(stage) {
  try { appendFileSync(__TC_LOG, `[${new Date().toISOString()}] pid=${process.pid} ${stage}\n`) } catch { /* 忽略 */ }
}
__tcMark('P1-import')

export const name = 'dsh-taskcenter-ui'
export const inject = []

const UPSTREAM_HOST = '127.0.0.1'
const UPSTREAM_PORT = 9134          // 任务图谱服务（既有真源）
const NAV_PORT = 9180               // 项目导航服务（会话绑定 / 版本 / 提示词）
const UPSTREAM_TIMEOUT_MS = 5000
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/
const SID_RE = /^session-[A-Za-z0-9._-]{1,80}$/

function upstream(method, path, body, port = UPSTREAM_PORT) {
  return new Promise((resolve) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8')
    const headers = { accept: 'application/json' }
    if (payload !== null) {
      headers['content-type'] = 'application/json'
      headers['content-length'] = String(payload.length)
    }
    const req = http.request(
      { host: UPSTREAM_HOST, port, path, method, headers, timeout: UPSTREAM_TIMEOUT_MS },
      (res) => {
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => resolve({ ok: true, status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }))
      },
    )
    req.on('timeout', () => req.destroy(new Error('upstream timeout')))
    req.on('error', (err) => resolve({ ok: false, error: err instanceof Error ? err.message : String(err) }))
    if (payload !== null) req.write(payload)
    req.end()
  })
}

function readJson(req) {
  return new Promise((resolve) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')) } catch { resolve({}) }
    })
    req.on('error', () => resolve({}))
  })
}

function settled(result) {
  if (!result.ok) return [502, JSON.stringify({ ok: false, error: '任务图谱服务(9134)不可达：' + result.error })]
  return [result.status, result.body]
}

function createApiHandler() {
  return async function handler(req, res) {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const routePath = url.pathname.replace(/^\/api\/taskcenter/, '').replace(/\/+$/, '') || '/'
    const method = String(req.method ?? 'GET').toUpperCase()
    const send = (status, text) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(text)
    }
    try {
      // ── 项目导航（9180）：会话绑定 / 目标版本 / 路线图 / 提示词 / 同步状态 ──
      // 全部只读 + 一个绑定写操作；9180 侧只认回环，所以这条通路天然不外泄。
      if (routePath === '/nav' || routePath.startsWith('/nav/')) {
        const sub = routePath.slice(4) || '/overview'
        const qs = url.search || ''
        if (method === 'GET') {
          return send(...settled(await upstream('GET', '/api/nav' + sub + qs, undefined, NAV_PORT)))
        }
        if (method === 'POST') {
          const body = await readJson(req)
          return send(...settled(await upstream('POST', '/api/nav' + sub + qs, body, NAV_PORT)))
        }
        return send(405, JSON.stringify({ ok: false, error: 'method not allowed' }))
      }
      // 项目列表（只读）
      if (method === 'GET' && routePath === '/projects') {
        return send(...settled(await upstream('GET', '/api/projects')))
      }
      // 单项目详情（tasks + 最近 50 条变更集；只读）
      if (method === 'POST' && routePath === '/project') {
        const body = await readJson(req)
        const id = String(body.id || '')
        if (!ID_RE.test(id)) return send(400, JSON.stringify({ ok: false, error: 'invalid id' }))
        return send(...settled(await upstream('GET', '/api/projects/' + encodeURIComponent(id))))
      }
      // 阶段模板与证据等级（只读）
      if (method === 'GET' && routePath === '/meta') {
        return send(...settled(await upstream('GET', '/api/project-meta')))
      }
      // 待确认变更集的人工拍板（唯一写操作；铁律 15 的闸门在 9134 侧，这里只透传）
      if (method === 'POST' && routePath === '/confirm') {
        const body = await readJson(req)
        const pid = String(body.project_id || '')
        if (!ID_RE.test(pid)) return send(400, JSON.stringify({ ok: false, error: 'invalid project_id' }))
        return send(...settled(await upstream('POST', '/api/projects/' + encodeURIComponent(pid) + '/confirm', {
          changeset: String(body.changeset || ''),
          accept: body.accept === true,
          reason: String(body.reason || ''),
        })))
      }
      return send(404, JSON.stringify({ ok: false, error: 'unknown taskcenter route' }))
    } catch (err) {
      return send(500, JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }))
    }
  }
}

export async function apply(ctx) {
  __tcMark('P2-apply')
  // webServer 在宿主装配期可能晚于本插件就绪 —— 直接读必是 undefined
  //（our-free-model 注释 L1388 同款坑），必须用 ctx.inject 挂 fiber 等它。
  ctx.inject(['webServer'], (scoped) => {
    const server = scoped.webServer
    server.register({ kind: 'prefix', path: '/api/taskcenter', handler: createApiHandler() })
    __tcMark('P3-routes-registered')
    ctx.logger?.info?.('dsh-taskcenter-ui: 代理路由已挂载（/api/taskcenter/* → 127.0.0.1:' + UPSTREAM_PORT + '）')
  })
}
