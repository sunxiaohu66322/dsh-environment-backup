/**
 * 墨枢控制面自检 —— 直接驱动 index.js 注册的三个工具的真实 execute 路径。
 *
 * 默认只读：跑 mozhu_status，以及对 mozhu_fix 做 dry_run，并断言 dry_run
 * 没有改动任何配置。加 `--apply` 才真正落地修复（打开 Chat Completions 开关
 * 并探活）。加 `--probe` 让 status 也真实调一次模型（花 token）。
 *
 *   node verify.mjs
 *   node verify.mjs --probe
 *   node verify.mjs --apply
 */

import { apply } from './index.js'

const argv = new Set(process.argv.slice(2))
const APPLY = argv.has('--apply')
const PROBE = argv.has('--probe')
const BASE = process.env.MOZHU_BASE ?? 'http://127.0.0.1:8005'

const defs = new Map()
const ctx = { tools: { register(definition) { defs.set(definition.name, definition) } } }
apply(ctx, {})

let failures = 0
function check(label, condition, detail = '') {
  if (condition) {
    console.log(`  ✓ ${label}`)
  } else {
    failures++
    console.log(`  ✗ ${label}${detail ? ` — ${detail}` : ''}`)
  }
}

const signal = new AbortController().signal

async function call(name, args) {
  const definition = defs.get(name)
  if (definition === undefined) throw new Error(`工具 ${name} 没有注册`)
  return definition.execute(args, { signal, abort: () => {} })
}

async function panel() {
  const response = await fetch(`${BASE}/api/v1/llm-control`)
  return (await response.json()).config
}

console.log(`墨枢控制面自检 · ${BASE}`)
console.log(`注册到的工具：${[...defs.keys()].join(', ')}`)
check('三个工具都注册了', ['mozhu_status', 'mozhu_config', 'mozhu_fix'].every(n => defs.has(n)))
for (const [toolName, definition] of defs) {
  check(`${toolName} 有 output.render`, typeof definition.output?.render === 'function')
  check(`${toolName} 的 parameters 是 object 根`, definition.parameters?.type === 'object')
}

console.log('\n[1] mozhu_status（只读）')
const status = await call('mozhu_status', { novel: '红星财阀', probe: PROBE })
console.log(status && defs.get('mozhu_status').output.render({}, status)[0].text
  .split('\n').map(line => `    ${line}`).join('\n'))
check('后端在跑', status.backend.up === true)
check('拿到模型档', status.profiles.length > 0, `profiles=${status.profiles.length}`)
check('返回里没有密钥原文', !JSON.stringify(status).includes('user_2Hyi'))
check('识别出小说', status.novels.length > 0)
check('标题子串能匹配到小说', status.novel?.id === 'novel-cs-64c4f8d4', JSON.stringify(status.novel?.id))
check('小说设定集条目数存在', status.novel?.bible != null, JSON.stringify(status.novel?.bible))
check('有就绪度清单', Array.isArray(status.issues))
if (PROBE) check('激活档探活成功', status.probe?.ok === true, status.probe?.error ?? '')

const missing = await call('mozhu_status', { novel: '这本书不存在' })
check('查不到的书报 novel-not-found', missing.issues.some(issue => issue.code === 'novel-not-found'))
check('查不到时不伪造小说', missing.novel === null)

console.log('\n[2] mozhu_fix --dry_run（必须零写入）')
const before = await panel()
const dry = await call('mozhu_fix', { dry_run: true, probe: false })
console.log(dry.message.split('\n').map(line => `    ${line}`).join('\n'))
const afterDry = await panel()
check('dry_run 没改 profiles',
  JSON.stringify(before.profiles) === JSON.stringify(afterDry.profiles))
check('dry_run 没改激活档', before.active_profile_id === afterDry.active_profile_id)

console.log('\n[3] mozhu_config update-profile（写入当前值，应无漂移）')
const active = before.profiles.find(profile => profile.id === before.active_profile_id)
if (active === undefined) {
  check('有激活档可测', false)
} else {
  const result = await call('mozhu_config', {
    action: 'update-profile',
    profile: active.id,
    temperature: active.temperature,
    max_tokens: active.max_tokens,
    model: active.model,
    base_url: active.base_url,
  })
  check('update-profile 返回了档案摘要', typeof result.profile?.id === 'string')
  check('返回值里没有密钥原文', !JSON.stringify(result).includes('user_2Hyi'))
  const afterWrite = await panel()
  const same = afterWrite.profiles.find(profile => profile.id === active.id)
  check('写回后其余字段没丢', Object.keys(active).every(key => key in same),
    `缺 ${Object.keys(active).filter(key => !(key in same)).join(',')}`)
  check('写回后 api_key 还在', same.api_key === active.api_key)
  check('写回后 profiles 数量不变', afterWrite.profiles.length === before.profiles.length)
  check('写回后激活档不变', afterWrite.active_profile_id === before.active_profile_id)
}

console.log('\n[4] mozhu_config set-embedding（写入当前值）')
const embeddingBefore = await (await fetch(`${BASE}/api/v1/settings/embedding/`)).json()
const embeddingResult = await call('mozhu_config', {
  action: 'set-embedding',
  embedding_mode: embeddingBefore.mode,
  embedding_base_url: embeddingBefore.base_url,
  embedding_model: embeddingBefore.model,
})
check('set-embedding 成功', embeddingResult.action === 'set-embedding')
const embeddingAfter = await (await fetch(`${BASE}/api/v1/settings/embedding/`)).json()
check('嵌入配置没漂移',
  embeddingAfter.mode === embeddingBefore.mode
  && embeddingAfter.base_url === embeddingBefore.base_url
  && embeddingAfter.model === embeddingBefore.model)

console.log('\n[5] mozhu_config set-novel（写入当前值）')
const novelList = await (await fetch(`${BASE}/api/v1/novels/`)).json()
const novelBefore = novelList.find(n => n.id === 'novel-cs-64c4f8d4')
const novelResult = await call('mozhu_config', {
  action: 'set-novel',
  novel: '红星财阀',
  target_words_per_chapter: novelBefore.target_words_per_chapter,
})
check('set-novel 成功', novelResult.action === 'set-novel')
check('小说设置没漂移', novelResult.novel.target_words_per_chapter === novelBefore.target_words_per_chapter)
check('标题没被改坏', (await (await fetch(`${BASE}/api/v1/novels/`)).json())
  .find(n => n.id === 'novel-cs-64c4f8d4').title === novelBefore.title)

console.log('\n[6] 参数校验（错误输入必须抛错）')
for (const [label, args] of [
  ['缺 action', {}],
  ['未知 action', { action: 'nope' }],
  ['activate 缺 profile', { action: 'activate' }],
  ['找不到的档案', { action: 'activate', profile: '__missing__' }],
  ['set-novel 缺字段', { action: 'set-novel', novel: 'x' }],
]) {
  let threw = false
  try {
    await call('mozhu_config', args)
  } catch {
    threw = true
  }
  check(`${label} 被拒绝`, threw)
}

console.log('\n[7] mozhu_config remove-profile 的护栏（只读，不改配置）')
const guard = await panel()
const activeGuard = guard.profiles.find(profile => profile.id === guard.active_profile_id)
let activeThrew = false
try {
  await call('mozhu_config', { action: 'remove-profile', profile: activeGuard.id })
} catch {
  activeThrew = true
}
check('删除当前激活档被拒绝', activeThrew)
check('护栏生效后模型档数量没变', (await panel()).profiles.length === guard.profiles.length)
check('护栏生效后激活档没变', (await panel()).active_profile_id === guard.active_profile_id)

if (APPLY) {
  console.log('\n[8] mozhu_fix（真实落地 + 探活）')
  const fixed = await call('mozhu_fix', { dry_run: false, start: true, probe: true })
  console.log(fixed.message.split('\n').map(line => `    ${line}`).join('\n'))
  check('有档案被修', fixed.patched_profiles.length > 0 || fixed.probes.some(p => p.ok))
  check('至少一条链路可用', fixed.working_profile_id !== null,
    fixed.probes.map(p => `${p.profile_id}: ${p.error}`).join(' | '))
  const afterApply = await panel()
  const openaiProfiles = afterApply.profiles.filter(p => (p.protocol ?? 'openai') === 'openai')
  check('所有 OpenAI 协议档案都改走 Chat Completions',
    openaiProfiles.every(p => p.use_legacy_chat_completions === true),
    openaiProfiles.map(p => `${p.id}=${p.use_legacy_chat_completions}`).join(' '))
  check('active_profile_id 没被改掉', afterApply.active_profile_id === before.active_profile_id)
  check('profiles 数量不变', afterApply.profiles.length === before.profiles.length)
} else {
  console.log('\n[8] 跳过真实修复（加 --apply 才落地）')
}

console.log(failures === 0 ? '\n全部通过。' : `\n${failures} 项失败。`)
process.exit(failures === 0 ? 0 : 1)
