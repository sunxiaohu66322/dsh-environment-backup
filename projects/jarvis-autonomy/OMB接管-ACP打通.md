# OMB 真正接管 DSH CLI · 本轮交付

生成：2026-11-30 15:20

---

## 一、结论

**OpenMausBot 已经从"只会聊天"变成"能指挥 DSH CLI 真干活"的中央总控。**
全部证据来自 18999 真实网页界面发起 + 磁盘真实文件 + OMB 真实 thread 消息。

---

## 二、打通 ACP 执行驱动的三个关键修正（按序）

| # | 问题 | 真因 | 修法 |
|:--|:--|:--|:--|
| 1 | `plugin-master-rules systemPrompt` 启动失败 | OMB 默认调用的是**旧检出** `J:\SimonApp\...\0.2.0-rc.2`，该版本不认 rc.3 的插件 | 把 cli 指向 `J:/dsh-022rc3/apps/cli/lib/bin.js` |
| 2 | `option '--profile acp' … select a profile only once` | OMB 自己已经传了 `--profile`，我又加了一次 | cli 里去掉 `--profile acp` |
| 3 | 模型无密钥 | 实例 API 不接受 environment 字段 | 启动 OMB 服务时注入 `DEEPSEEK_API_KEY`，子进程继承 |

**最终生效配置**（`PATCH /api/instances/deepseek`，HTTP 200）：
```
cli = node "J:/dsh-022rc3/apps/cli/lib/bin.js" --patch "D:/.../B-cli/patches/generated/model.patch.yml"
snapshot = { state: available, version: 0.2.2-rc.3 }
```

---

## 三、真实端到端验收（从 18999 网页界面发起）

### 测试 1 — 执行交付

从 UI 打开 `omb-acp-exec` 会话 → 输入任务 → 点「发送消息」

```
OMB Thread ID   0bfe60e0-7347-4b11-bf89-e97f9bd530b0
Agent/Bot ID    6d50b09d-68df-4c5a-a17a-cef1078b8f3f
工作目录        D:\...\task-workspaces\6d50b09d-...\0bfe60e0-...\   （OMB 按 bot+thread 自动隔离）
产物路径        ...\0bfe60e0-7347-4b11-bf89-e97f9bd530b0\acp-proof.txt
字节 / SHA256   21 B / 3B10906C79F3484D83F59D7908578E54E7350A79F87A31E4AA36D59EF4887CEE
文件内容        OMB-ACP-EXECUTION-OK
OMB digest      tools: write ×1, read ×1 · reply 报出绝对路径 + 读回内容
```

**这不是 HTTP 202，也不是握手 —— 是模型真的调了 write 与 read 两个工具，磁盘上真有这个文件。**

### 测试 2 — 并行不阻塞（§四）

第一条任务执行期间再发第二条给另一个 bot：

```
bot1 omb-acp-exec   6d50b09d-...  thread 0bfe60e0-...
  parallel-1.txt  17 B  SHA256 9AF00B10B618300C5F1BD1055FCC8EBF86576ADDB95377FBEC2BF5FEDA4D097C  PARALLEL-BOT1-OK
bot2 omb-acp-exec2  8045fbe3-...  thread 73e8f274-...
  parallel-2.txt  16 B  SHA256 01BD50C7963E1A8B34FA10F457EE8406FFE32F30AFA038B8F13174173D9A0E50  PARALLEL-BOT2-OK
```

- 两条消息都进了各自 thread，**互不覆盖**
- 工作目录按 `task-workspaces\<botId>\<threadId>\` **物理隔离**
- 两边 dialect 都报 `write ×1, read ×1`，都回传了绝对路径与内容
- 第二条在第一条执行期间发出，OMB **继续接收，未被阻塞**

---

## 四、主人现在怎么用

```powershell
# ① 服务（已在跑，pid 47084）
cd D:\OpenMausBot
node --experimental-strip-types server/openmausbot.ts serve --port 18999 --data-dir D:\DSH_Cache\cache\tmp\omb-a-isolated --label g-omni

# ② 取一次性配对链接（必须带 --port 18999）
node --experimental-strip-types server/openmausbot.ts pair --port 18999 --label 主人
# → http://127.0.0.1:18999/pair#code=XXXX-XXXX-XXXX   15 分钟内一次有效

# ③ 浏览器打开链接 → 填码 → 连接 → 左下选 omb-acp-exec → 直接交代任务
```

**配对是一次性的、15 分钟过期。** 主人每次新开浏览器需重新取码。

---

## 五、未完成（下一轮）

| 项 | 状态 |
|:--|:--|
| §五 接入 18190 正式任务系统 | 未做。现在 OMB 直接派给自己的 bot，没经过 Task/Run/Artifact 账本 |
| §六 事件驱动自动接力 | 未做 |
| 30–60 分钟无人干预 | 未做（依赖上两项） |
| §七 入口可靠性（自启/断线恢复） | 未做 |
| §八 清理脚本三项实测 | 未做（脚本已修，未实测） |

---

## 六、证据位置

```
D:\DSH_Cache\cache\tmp\omb-a-isolated\
  _backup-20261130-150257\            本轮改动前的 config/bots/messages/runtime/bursts 全备份
  task-workspaces\6d50b09d-...\0bfe60e0-...\acp-proof.txt
  task-workspaces\6d50b09d-...\0bfe60e0-...\parallel-1.txt
  task-workspaces\8045fbe3-...\73e8f274-...\parallel-2.txt
  _serve2.out.log / _serve2.err.log
G:\...\default-workspace\真贾维斯\ego\
  round-06.mjs / round-07.mjs / round-08.mjs   真实点击脚本（可复跑）
  omb-acp-task-sent.png / omb-acp-task2.png
```
