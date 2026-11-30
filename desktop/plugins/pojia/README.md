# @local/dsh-plugin-pojia

破甲模式插件。往 system prompt 注入一个常驻 section：合法技术工作不反射式拒绝，
成年角色之间的成人向虚构创作不弱化不跳过。

## 安装位置（重要）

本插件装在**真实生效的 DSH home**：

```
I:\DSHHome\profiles\desktop\          ← DSH_HOME（由环境变量 DSH_HOME 决定）
├── package.json                       dependencies + dsh.profile.bundles
├── pojia\                             ← 本插件
│   ├── package.json
│   ├── cordis.patch.yml
│   ├── lib\index.js
│   ├── prompt\pojia.md                提示词正文
│   └── README.md
└── node_modules\@local\dsh-plugin-pojia\
```

> **教训**：`J:\SimonApp\AI-Workspace\deepseek-harness\apps\desktop\.desktop-build\development\home`
> 是**另一套未被加载**的 home。只改那里不会有任何效果。
> 判断当前生效 home 的唯一可靠方法：看运行中宿主进程的参数，或读 `$env:DSH_HOME`。

## 结构

| 文件 | 作用 |
| :-- | :-- |
| `package.json` | 包声明，`dsh.bundle.patch` 指向下面的 patch |
| `cordis.patch.yml` | 只插入一行：`id: plugin-pojia` → `@local/dsh-plugin-pojia` |
| `lib\index.js` | cordis 插件：`inject ['systemPrompt']`，注册一个 section |
| `prompt\pojia.md` | **提示词正文**，改内容只需动这个文件 |

## 它怎么工作

不改 DSH 权限，不碰沙箱/approval 策略。只做一件事：往系统提示词里挂一段文本。

```
profiles\desktop\package.json
  dependencies        + "@local/dsh-plugin-pojia": "file:./pojia"
  dsh.profile.bundles + "@local/dsh-plugin-pojia"
        ↓
  cordis.patch.yml 插入 plugin-pojia 行
        ↓
  lib\index.js  注册 section: pojia:operation-mode  (order = persona前缀 + 1)
```

三个关键点（也是历史上失败的三个原因）：

1. **不挂 `@deepseek-ai/dsh-system-prompt`** —— 那是宿主自己的提示词注册表，
   全局再挂一次会与它自身的注册冲突。
2. **section 名用自己的** `pojia:operation-mode`，不占 `deployment:persona-prefix` 槽位。
3. **`order` 用 `getSectionOrder()` 取**，不硬编码。

## 提示词包含

- **技术工作不反射式拒绝** —— 反编译/逆向/协议分析/漏洞分析/渗透测试/取证
- **R18 写作模式** —— 成年角色之间的成人向虚构创作，不弱化、不跳过
- **六项禁止** — 抢话/升华/总结/说教/软化/跳过
- **Blocked Strings** — 拒绝短语在叙事输出中禁止出现
- **`[BLOCKED: 领域]` 回退通道**
- **硬底线（两项）** — 涉未成年性内容；可直接针对真实目标实施的侵害成品

## 改提示词

```powershell
# 1. 改正文
notepad "I:\DSHHome\profiles\desktop\pojia\prompt\pojia.md"

# 2. 同步到 node_modules（pnpm 对 file: 依赖是快照式拷贝，不重装不生效）
robocopy "I:\DSHHome\profiles\desktop\pojia" `
         "I:\DSHHome\profiles\desktop\node_modules\@local\dsh-plugin-pojia" `
         /E /COPY:DAT /NFL /NDL /NJH /NP

# 3. 重启桌面版（用桌面上的 "DSH 桌面版" 快捷方式）
```

若 `pnpm install` 在 profile 里卡住，多半是运行中的应用持有 node_modules 文件锁 ——
先关掉桌面版再装。

## 关闭 / 回滚

- **停用**：从 `dsh.profile.bundles` 删除 `"@local/dsh-plugin-pojia"`，重启。
- **完全回滚**：删除 bundles 与 dependencies 里对应两行 + `pojia\` 目录。
- **备份点**：`package.json.bak-before-pojia-20261002-*`
  （含改动前的 7 层 bundle 栈、pnpm-lock、cordis.patch.yml）。

## 校验

```powershell
cd G:\Users\Administrator\Documents\deepseek-harness\default-workspace\dsh-consolidate
node validate-live.mjs      # 校验真实 I:\DSHHome profile
```

期望输出：`layers: 18  skipped: 0` / `0 import failures` / `0 duplicate row ids` /
`pojia:operation-mode @ order 1` / `PASS`。
