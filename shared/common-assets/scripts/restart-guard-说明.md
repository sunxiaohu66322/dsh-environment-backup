# DSH 重启交付保护机制 · 使用说明

> 位置：`I:\DSHHome\scripts\restart-guard.ps1`
> 状态目录：`I:\DSHHome\logs\restart-guard\`
> 版本：v1（第一期 · 轻量版）2026-11-03

---

## 一、它是什么

一个**独立的「交付验收员」**，不是大模型、不装插件、不调任何 AI API、不改路由。

| 角色 | 职责 |
|:--|:--|
| 本地 AI | 干活：改配置、代码、脚本，完成任务 |
| **本检查器** | **验收**：查文件哈希、修改时间、后台任务、配置语法 |
| 你（主人） | 只负责：拿到有效许可后，正常重启一次 |

**要解决的具体问题**：反复出现的「AI 说做好了让你重启 → 你重启了 → AI 说重启太早 / 配置又变了 → 最终归咎于你」。

---

## 二、五个命令

```powershell
# 1. 施工收口：只出快照，不签许可
pwsh -NoProfile -File I:\DSHHome\scripts\restart-guard.ps1 prepare --Files "A;B;C"

# 2. 签发许可：全绿才签，签完立刻冻结
pwsh -NoProfile -File I:\DSHHome\scripts\restart-guard.ps1 freeze --Note "改了什么" --Files "A;B;C"

# 3. 重启后核验：PASS / FAIL
pwsh -NoProfile -File I:\DSHHome\scripts\restart-guard.ps1 verify

# 4. 看当前状态
pwsh -NoProfile -File I:\DSHHome\scripts\restart-guard.ps1 status

# 5. 作废许可（冻结期发现问题必须先跑这个）
pwsh -NoProfile -File I:\DSHHome\scripts\restart-guard.ps1 void --Reason "为什么"
```

**`--Files` 分隔符**：用**分号** `;`（PowerShell `-File` 传参时逗号不会拆数组）。
省略 `--Files` 则用默认监视清单：

```
I:\DSHHome\AGENTS.md
I:\DSHHome\MASTER.md
I:\DSHHome\profiles\desktop\package.json
I:\DSHHome\profiles\desktop\cordis.patch.yml
I:\DSHHome\profiles\desktop\pnpm-lock.yaml
```

---

## 三、三条不可省的设计

| 设计 | 为什么必须 | 不做的后果 |
|:--|:--|:--|
| **SHA256 快照** | 时间戳会被复制/同步工具篡改，哈希不会 | 时间戳看着没变、内容其实变了 → 假通过 |
| **许可 ID** | 每次签发独立编号（如 `RG-20261103-003155-XHMQ`） | 上一次的许可被复用 → 冒充本次验收 |
| **冻结后失效** | 签完即冻结，此后任何写入都被 verify 抓出 | AI 一边叫人重启、一边偷偷改配置 |

---

## 四、签发前的八项检查（缺一不签）

| # | 检查 | 判据 |
|:--|:--|:--|
| ① | 文件存在 | 每个 `--Files` 路径都存在 |
| ② | 写入调用已返回 | 文件能被独占打开（没有残留写句柄） |
| ③ | 后台任务已结束 | 白名单外没有命中危险关键字的进程/计划任务 |
| ④ | 真实 mtime 可读 | 至少一个文件的 mtime 有效 |
| ⑤ | 语法/结构校验 | `.json` 解析、`.ps1` 解析、`.py` 编译、`.md` UTF-8 |
| ⑥ | 生效目标正确 | 路径就是运行时真读的那个（不是模板副本） |
| ⑦ | 路径+mtime+hash 已记录 | 落进 `permit.json` 与 `history/<ID>.json` |
| ⑧ | 无未执行的修改计划 | 由 Agent 在 `--Note` 里声明 |

---

## 五、后台任务白名单（本机实测必需）

**为什么需要它**：2026-11-03 实测本机常驻 **80+ 个 pythonw** 与多个长期服务。
若把所有后台进程都当风险，本工具将**永远无法签发许可**。

白名单内的（不算「正在改配置」）：
`laya_router` / `pythonw.exe` / `node.exe` / `electron.exe` / `ollama` / `llama-server` /
`WeChatAppEx` / `Weixin` / `vivoSyncService` / `magpie` / `chrome` / `Code.exe` …

计划任务另有 `benignTasks`：`日志同步` / `报告站` / `Task Graph` / `DSH项目导航` / `Ollama` / `llama.cpp`。

**危险关键字（命中即拒绝签发）** —— 只匹配像在跑写操作的实词：

```
npm install / pnpm add / pip install / winget install
migrate.py / migration
pnpm build / npm run build / vite build
同步.py / sync.py / 导出.py / 采集.py / 部署.py / deploy.py
```

⚠️ **绝不用 `sync` / `import` / `build` / `upgrade` 这种通用词** ——
2026-11-03 实测踩过：`node.exe`（DSH 主进程本身）的命令行里带 `--build`、
微信 `WeChatAppEx` 的命令行里带 `upgrade`，全被误判成「正在改配置」。

---

## 六、verify 的两条判据（铁律 18 同一标准）

```
① 进程启动时间 > 冻结时间  →  这批改动已被加载
② 冻结前后 PID 不同        →  确实重启过（不是只换了窗口）
③ 所有受监控文件 sha256 与快照一致 → 冻结后没人偷改
```

**三条全绿才 PASS。** 只看文件时间戳推断「配置已被加载」是**不允许**的 ——
必须结合真实进程与运行配置验证。

---

## 七、安全边界（第一期硬约束）

- ❌ 不杀进程
- ❌ 不重启 DSH
- ❌ 不改 Windows 权限或 ACL
- ❌ 不删除任何文件、日志、配置
- ❌ 不读取记录 API Key / 密码（只读哈希与元数据；语法校验也不打印内容）
- ❌ 不依赖云端模型（静态扫描已证：零网络调用）

**检查失败 → 一律阻止签发。**

---

## 八、已知限制（如实列）

| # | 限制 | 说明 |
|:--|:--|:--|
| 1 | **不能主动阻止写入** | 第一期只能「事后发现冻结期被改」，不能拦截。真正的写入拦截需要接入 DSH 工具钩子（第二期） |
| 2 | **YAML 为弱校验** | 本机无 pyyaml，只做「UTF-8 可读 + 无 NUL 字节」，不做结构解析 |
| 3 | **后台任务靠关键字** | 不认识的「改配置」进程可能漏判；宁可漏也不误杀（误杀会让工具永远签不出许可） |
| 4 | **② 写入句柄检查是近似** | 用独占打开探测，不覆盖「写完了但还没 flush 到盘」的极端情况 |
| 5 | **多会话并发无法归因** | 能发现「文件变了」，不能知道「是哪个会话改的」，只能靠 `history/*.json` 时间线人工比对 |

---

## 九、真实案例（2026-11-03 上线当天就抓到）

```
00:10:10  某会话签发的 frozen 快照   cordis.patch.yml  22,683 B  a7f99f7e…
00:27:41  本会话开始（只读检查）
00:28:31  另一个会話改动该文件       → 23,602 B
（随后继续变化）                      → 24,318 B  1c6b1df7…
```

**这正是本工具存在的理由**：两个会话同时动配置时，手工方式无法知道
「谁在什么时候把文件改成了什么」。有了 SHA256 快照 + 许可 ID，
`verify` 会直接报出 `a7f99f7e… → 1c6b1df7…` 并判定 FAIL。

---

## 十、第二期（暂不做）

如果 DSH 支持工具调用前后的钩子，再让**文件写入工具**检查重启许可状态，
冻结期间直接拒绝相关写入。**第一期稳定运行一段时间后再考虑。**
