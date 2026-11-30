/**
 * Windows 桌面自动化 —— 六件套 `desktop_*` Host 工具。
 *
 * 为什么按控件名点、不按坐标点：坐标是屏幕上的像素位置，窗口一挪、分辨率一换、
 * 软件一升级就全废；控件名是程序自己给按钮起的名字，稳得多。实测同一台机器上
 * 资源管理器"刷新"按钮的控件名可读可点，而比特浏览器 / 向日葵这类自绘界面
 * **读不到任何控件** —— 那种窗口只能走 CDP，不是这套工具的活。
 *
 * 本模块只用 node 内置能力，靠 `spawn` 调 Python（`F:\pyenvs\douyin` 那个环境装了
 * uiautomation / pyautogui）；脚本是 `桌面工具\桌面工具.py`，与本插件同一套逻辑，
 * 改行为改那个脚本即可，不必动插件。
 *
 * 安全设计（写在结构里，不是文档里）：
 *   · 屏蔽窗口：cmd / PowerShell / 注册表 / 任务管理器 / 磁盘管理 … 一律拒绝，
 *     匹配前两边 lower() —— 实测漏掉一次（标题是 "\WINDOWS\system32\cmd.exe" 全大写）。
 *   · 危险按钮：删除 / 卸载 / 格式化 / 重置 / 关机 / 重启 / 注销 / 清空 一律拒绝。
 *   · 无截图能力：主人明确选 A（不要"看屏幕"那档），故本插件与脚本里
 *     一个截图函数都没有 —— 不是关着开关，是根本不存在。
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'

/** 装了 uiautomation / pyautogui 的那个 Python；本机的系统 python 没有这些包。 */
const DEFAULT_PYTHON = 'F:\\pyenvs\\douyin\\Scripts\\python.exe'
/** 工具脚本体。 */
const DEFAULT_SCRIPT = 'G:\\Users\\Administrator\\Documents\\deepseek-harness\\default-workspace\\桌面工具\\桌面工具.py'
/** 单次调用上限；UIA 遍历大窗口有时要几秒。 */
const TIMEOUT_MS = 30000

export const name = 'desktop'
export const inject = ['tools']

function argError(tool, message) {
  throw new Error(`${tool}: ${message}`)
}

function readString(tool, args, key, { required = false } = {}) {
  const v = args[key]
  if (v === undefined || v === null || v === '') {
    if (required) argError(tool, `${key} is required`)
    return undefined
  }
  if (typeof v !== 'string') argError(tool, `${key} must be a string`)
  return v
}

function readInt(tool, args, key, { min, max, fallback } = {}) {
  const v = args[key]
  if (v === undefined || v === null) return fallback
  const n = typeof v === 'number' ? v : Number.parseInt(String(v), 10)
  if (!Number.isFinite(n)) argError(tool, `${key} must be an integer`)
  if (min !== undefined && n < min) argError(tool, `${key} must be >= ${min}`)
  if (max !== undefined && n > max) argError(tool, `${key} must be <= ${max}`)
  return n
}

/**
 * 跑工具脚本，返回 stdout 文本。
 * 退出码 1 且 stdout 有内容时按"业务拒绝"处理（脚本用退出码区分不了），
 * 所以先看 stdout，再决定要不要当错误抛。
 */
function run(pythonPath, scriptPath, argv, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn(pythonPath, [scriptPath, ...argv], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    let err = ''
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error(`desktop: 调用超过 ${TIMEOUT_MS}ms 未返回，已中止`))
    }, TIMEOUT_MS)
    const onAbort = () => {
      clearTimeout(timer)
      child.kill()
      reject(new Error('desktop: 调用被取消'))
    }
    if (signal) {
      if (signal.aborted) return onAbort()
      signal.addEventListener('abort', onAbort, { once: true })
    }
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { err += d })
    child.on('error', (e) => {
      clearTimeout(timer)
      reject(new Error(`desktop: 起不来 Python（${pythonPath}）：${e.message}`))
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
      const text = (out || '').trim()
      if (code === 0 && text) return resolve(text)
      if (text) return resolve(text) // 业务性拒绝（如"拒绝：窗口…"）也是正常输出
      reject(new Error(`desktop: 脚本退出码 ${code}${err.trim() ? `，stderr: ${err.trim()}` : ''}`))
    })
  })
}

/** 六个工具共用的参数与包装。 */
function toolDefs() {
  return [
    {
      name: 'desktop_windows',
      description:
        '列出 Windows 上所有可见窗口（标题 + 位置 + 尺寸 + 是否活动）。'
        + '这是桌面自动化的第一步 —— 先看有什么窗口，再决定操作哪一个。'
        + '`keyword` 只返回标题含该词的窗口，省略则返回全部。'
        + '注意：窗口标题里带 "管理员:" 的一律是提权窗口，后续操作会被安全策略拒绝。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          keyword: { type: 'string', description: '只列标题含此词的窗口（不区分大小写）。省略 = 全部。' },
        },
      },
      build: (a) => ['desktop_windows', readString('desktop_windows', a, 'keyword', {}) ?? ''],
    },
    {
      name: 'desktop_focus',
      description:
        '按标题把某个窗口拉到最前（必要时从最小化恢复）。'
        + '在做点击/打字之前通常要先 focus，否则输入会跑到别的窗口。'
        + '`title` 是子串匹配；`exact` 为 true 时要求标题完全相等。'
        + '安全策略会拒绝 cmd / PowerShell / 注册表 / 任务管理器 / 磁盘管理等窗口。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['title'],
        properties: {
          title: { type: 'string', description: '窗口标题（子串匹配，不区分大小写）。' },
          exact: { type: 'boolean', description: 'true = 标题必须完全相等。默认 false。' },
        },
      },
      build: (a) => [
        'desktop_focus',
        readString('desktop_focus', a, 'title', { required: true }),
        a.exact === true ? '1' : '0',
      ],
    },
    {
      name: 'desktop_uia',
      description:
        '读某个窗口的控件树 —— 列出它里面的按钮 / 输入框 / 菜单项 / 列表项及其名称和位置。'
        + '点任何东西之前先用它：控件名是 `desktop_click` 的入参来源。'
        + '只适用于标准 Win32 控件程序（资源管理器、Office、记事本等）；'
        + '凡是自绘界面的程序（比特浏览器、向日葵、多数 Chromium 套壳）会返回"没读到控件" —— '
        + '那种窗口改用 CDP 控制，不是本工具的适用范围。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['title'],
        properties: {
          title: { type: 'string', description: '窗口标题（子串匹配）。' },
          max_items: { type: 'integer', description: '最多返回多少个控件，1–300。默认 80。' },
          depth: { type: 'integer', description: '控件树递归深度，1–10。默认 6。' },
        },
      },
      build: (a) => [
        'desktop_uia',
        readString('desktop_uia', a, 'title', { required: true }),
        String(readInt('desktop_uia', a, 'max_items', { min: 1, max: 300, fallback: 80 })),
        String(readInt('desktop_uia', a, 'depth', { min: 1, max: 10, fallback: 6 })),
      ],
    },
    {
      name: 'desktop_click',
      description:
        '在某个窗口里按控件名点击（不依赖屏幕坐标，窗口移动或分辨率变化都不受影响）。'
        + '`control` 先精确匹配、再子串匹配；重名时用 `nth` 指定第几个。'
        + '按下去收不回来的按钮（删除 / 卸载 / 格式化 / 重置 / 关机 / 重启 / 注销 / 清空）一律拒绝，'
        + '在系统窗口（cmd / PowerShell / 注册表 / 任务管理器 / 磁盘管理）里也一律拒绝。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'control'],
        properties: {
          title: { type: 'string', description: '窗口标题（子串匹配）。' },
          control: { type: 'string', description: '控件名，来自 desktop_uia 的输出。' },
          nth: { type: 'integer', description: '同名控件取第几个，0 起。默认 0。' },
        },
      },
      build: (a) => [
        'desktop_click',
        readString('desktop_click', a, 'title', { required: true }),
        readString('desktop_click', a, 'control', { required: true }),
        String(readInt('desktop_click', a, 'nth', { min: 0, max: 100, fallback: 0 })),
      ],
    },
    {
      name: 'desktop_type',
      description:
        '往当前焦点处打字。含中文会自动走剪贴板粘贴（pyautogui 直接打不出中文），'
        + '纯英文数字则逐字输入。调用前请先用 desktop_focus + desktop_click 把焦点放到目标输入框。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['text'],
        properties: {
          text: { type: 'string', description: '要输入的文本。' },
        },
      },
      build: (a) => ['desktop_type', readString('desktop_type', a, 'text', { required: true })],
    },
    {
      name: 'desktop_keys',
      description:
        '发送键盘快捷键，如 "ctrl+s"、"alt+tab"、"enter"、"esc"、'
        + '"ctrl+shift+left" 这类。用 "+" 连接修饰键与主键。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['combo'],
        properties: {
          combo: { type: 'string', description: '快捷键，如 "ctrl+s"。' },
        },
      },
      build: (a) => ['desktop_keys', readString('desktop_keys', a, 'combo', { required: true })],
    },
  ]
}

export function apply(ctx, config) {
  const pythonPath = (config && config.pythonPath) || DEFAULT_PYTHON
  const scriptPath = (config && config.scriptPath) || DEFAULT_SCRIPT

  if (!existsSync(pythonPath)) {
    throw new Error(`desktop 插件：找不到 Python（${pythonPath}）。`
      + '这个环境要有 uiautomation 与 pyautogui；改配置里的 pythonPath 指向别处即可。')
  }
  if (!existsSync(scriptPath)) {
    throw new Error(`desktop 插件：找不到工具脚本（${scriptPath}）。`)
  }

  for (const def of toolDefs()) {
    ctx.tools.register({
      name: def.name,
      description: def.description,
      parameters: def.parameters,
      timeoutMs: TIMEOUT_MS + 5000,
      output: {
        schema: { type: 'object', additionalProperties: false, required: ['text'], properties: { text: { type: 'string' } } },
        render: (_args, value) => [{ type: 'text', text: value.text }],
      },
      async execute(args, exec) {
        const argv = def.build(args || {})
        const text = await run(pythonPath, scriptPath, argv, exec && exec.signal)
        return { text }
      },
      presentCall: (args) => ({ card: 'generic', title: `${def.name} ${JSON.stringify(args).slice(0, 60)}` }),
    })
  }
}
