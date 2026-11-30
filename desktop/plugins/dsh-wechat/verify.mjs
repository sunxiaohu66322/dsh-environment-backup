/**
 * Offline + live self-check for @local/dsh-wechat.
 *
 *   node verify.mjs          # pure argument/argv checks, no process spawned
 *   node verify.mjs --live   # also runs the registered tool with dryRun:true
 *                            # (spawns the real sender against the real WeChat)
 */
import { apply, parseArgs, buildArgv, targetLabel } from './index.js'

let failed = 0
const eq = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : `\n     got ${JSON.stringify(actual)}\n     want ${JSON.stringify(expected)}`}`)
}
const throws = (label, fn, needle) => {
  try {
    fn()
    failed++
    console.log(`FAIL ${label} — 没抛错`)
  } catch (error) {
    const ok = (error.message ?? '').includes(needle)
    if (!ok) failed++
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${label} — ${error.message}`)
  }
}

console.log('--- parseArgs ---')
eq('默认目标', parseArgs({ text: 'hi' }), { to: '文件传输助手', files: [], text: 'hi', dryRun: false })
eq('文件 + 文本', parseArgs({ files: ['D:\\a.md'], text: 'x' }),
  { to: '文件传输助手', files: ['D:\\a.md'], text: 'x', dryRun: false })
eq('去空格', parseArgs({ to: ' 老妈 ', files: [' D:\\a.md '] }),
  { to: '老妈', files: ['D:\\a.md'], dryRun: false })
eq('dryRun 只认 true', parseArgs({ text: 'a', dryRun: 'yes' }).dryRun, false)
throws('两者都没有', () => parseArgs({}), 'give files, text, or both')
eq('dryRun 可单独用（不发东西也能自检）', parseArgs({ dryRun: true }),
  { to: '文件传输助手', files: [], dryRun: true })
throws('files 不是数组', () => parseArgs({ files: 'D:\\a.md' }), 'files must be an array')
throws('空路径', () => parseArgs({ files: ['  '] }), 'non-empty path')
throws('空目标', () => parseArgs({ text: 'a', to: '' }), 'non-empty chat name')
throws('超量文件', () => parseArgs({ files: Array.from({ length: 21 }, (_, i) => `D:\\${i}.md`) }), 'at most 20')

console.log('--- buildArgv ---')
eq('带 - 开头文本仍是值',
  buildArgv('S', parseArgs({ text: '--dry-run' })),
  ['S', '--to=文件传输助手', '--text=--dry-run'])
eq('多文件一个 --file',
  buildArgv('S', parseArgs({ files: ['a', 'b'] })),
  ['S', '--to=文件传输助手', '--file', 'a', 'b'])
eq('dryRun 透传', buildArgv('S', parseArgs({ text: 'a', dryRun: true })),
  ['S', '--to=文件传输助手', '--text=a', '--dry-run'])

console.log('--- targetLabel ---')
eq('单文件', targetLabel(parseArgs({ files: ['D:\\x\\青魔.md'] })), '青魔.md → 文件传输助手')
eq('多文件', targetLabel(parseArgs({ files: ['a\\1.md', 'b\\2.md', 'c\\3.md'] })), '1.md、2.md 等 3 个 → 文件传输助手')
eq('纯文本', targetLabel(parseArgs({ text: 'hi' })), '文本 → 文件传输助手')

console.log('--- 注册 ---')
let tool = null
const ctx = {
  tools: { register: t => { tool = t }, get: () => undefined },
  systemPrompt: { section: () => {} },
}
apply(ctx, {})
eq('注册了 wechat_send', tool?.name, 'wechat_send')
eq('有 execute', typeof tool?.execute, 'function')
eq('有 presentCall', typeof tool?.presentCall, 'function')
eq('卡片标题', tool.presentCall({ files: ['D:\\x\\青魔.md'], to: '老妈' }).title, '微信: 青魔.md → 老妈')

if (process.argv.includes('--live')) {
  console.log('--- 实测（dry-run，不会发消息）---')
  try {
    const value = await tool.execute({ to: '文件传输助手', dryRun: true }, {})
    eq('ok', value.ok, true)
    eq('dryRun 透传', value.dryRun, true)
    console.log(value.log.trimEnd())
  } catch (error) {
    failed++
    console.log('FAIL 实测失败:', error.message)
  }
} else {
  console.log('\n(加 --live 再跑一次真实链路自检)')
}

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)
