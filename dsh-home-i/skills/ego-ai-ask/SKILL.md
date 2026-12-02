---
name: ego-ai-ask
description: >-
  在 ego lite 的「AI 空间」里问一句、拿答复原文（不碰主人标签、不弹窗、不抢焦点）。
  用于需要另一个 AI 当顾问（规划、评审、第二意见），或需要在已登录的镜像站里跑一轮问答的场景。
  含两条已实测跑通的路径：① DSH 原生 ego 工具六步；② 一条命令 `ask.cmd --prompt ... --out ...`。
  也用于排「ego 里明明登录着、AI 空间却显示要登录」这类问题（根因：AI 空间是独立 cookie 罐）。
whenToUse: 要请另一个 AI 出主意/评审/第二意见 · 要复用 ego 里已登录的站点跑问答 ·
  ego 工具里打开站点却是登录页 · 需要把「问一句拿答复」做成可重复的一步 · 排查 AI 空间与主浏览器登录态不一致。
---

# ego-ai-ask · 在 ego 的 AI 空间里问一句

**一句话：AI 空间是 agent 专属空间（`ownership=agent`），与主人的标签天然隔离；但它的 cookie 罐也是空的 —— 登录态必须每次从主浏览器灌进来。**

## 0. 三条硬事实（2026-11-28 实测，v1 交接文件里的两处已过时）

| # | 事实 | 证据 |
|:--|:--|:--|
| 1 | **AI 空间 0 条 cookie**，主浏览器 25 条（`ui-usertoken` / `ui-access-token` / `gfsessionid` / `_account`） | 空间内 `Network.getCookies` → `count:0`；主浏览器 `Storage.getCookies` → 匹配 25 条 |
| 2 | **入口是根域名** `https://newshare.jlkjy.cn/` | `/auth/login?carid=X` 现在一律落到「登录 - 输入 User Token」；根域名带 cookie 直接进 ChatGPT 界面 |
| 3 | **不能钉死 carid** | 车队列表 68 辆，`frz3olsg` 已不在其中；钉死旧 id 的表现就是「输入框出来了、发出去没回音、180 秒超时」 |

文件名取自实测：编辑器 `.ProseMirror`；答复结构 `你说：… / ChatGPT 说：…`；车忙提示「当前会话所属车繁忙」。

## 1. 路径 A · DSH 原生工具（短问答，最快，页面已在时约 8 秒）

六步，一步一个动作，不要合并：

```
1) ego_navigate  https://newshare.jlkjy.cn/            # 若落到 /list 或登录页 → 走第 2 步
2) 灌 cookie（只在本次空间缺登录态时做一次）：
   主浏览器导出 → 空间 Network.setCookies，见 §3
3) ego_js        document.querySelector('.ProseMirror') ? 'ready' : 'no'
4) ego_click     selector ".ProseMirror"
   ego_key       text "<问题>"                          # 不要用 fill，contenteditable 走 insertText/逐字
   ego_read_element .ProseMirror text                   # 确认字进去了再发
5) ego_key       key "Enter"
6) ego_js        轮询答复（片段见 §4），连续 4 秒不变 = 答完
```

判据：`stage=done` 且 `answer` 非空**且**页面文本较发送前增长 >20 字符（防把旧内容当新答复）。

## 2. 路径 B · 一条命令（长问题、要落盘、要退出码）

```powershell
# 首选（实测 60–92 秒，可重复）
node "I:\DSHHome-rc3\skills\ego-ai-ask\scripts\ask.mjs" --prompt "<问题>" --out D:\DSH_Cache\cache\tmp\answer.json

# 等价入口（内部同样直接调 node）
& 'I:\DSHHome-rc3\skills\ego-ai-ask\scripts\ask.cmd' --prompt "<问题>" --out D:\DSH_Cache\cache\tmp\answer.json
```

> **`--hidden`（走 wscript 隐藏窗口）2026-11-28 实测有故障**：两次分别 270 s / 116 s 后被杀，返回空 stage、无 steps、无 space，页面根本没开；而直调 node 两次都成功。所以默认走直调 node；需要完全无窗口时再试 `--hidden`，失败就退回直调。

- 自动做：导出主浏览器 cookie（值只走临时文件，不进命令行）→ 建空间 → 灌 cookie → 进根域名 → 输入 → 回车 → 轮询稳定 → 关空间 → 写 JSON
- `--entry` 换入口 · `--settle-ms` 稳定判定 · `--max-wait-ms` 总超时 · `--cdp-port` 主浏览器调试端口（默认 9224）· `--no-cookie` 跳过灌 cookie
- 退出码：`0` 成功 / `2` 参数错 / `3` ego 或 cookie 取不到 / `4` 入口打不开 / `5` 未登录或无输入框 / `6` 答复超时 / `7` 内部异常
- 输出字段：`ok` `stage` `answer`（原文，不摘要）`elapsed_ms` `cookies_bootstrapped` `space_id` `url_after` `steps`

**实测**：`--prompt "只回答两个字：收到"` → `ok:true` `stage:done` `answer:"收到"` `elapsed_ms:61270` `cookies_bootstrapped:13`。

## 3. 灌 cookie 的标准做法（唯一可行的一条）

```js
// ① 主浏览器（有登录态的那个，CDP 端口默认 9224）
const v = await (await fetch('http://127.0.0.1:9224/json/version')).json();
const ck = await new Promise((res, rej) => {          // WebSocket 是 Node 22+ 内置，不需要 ws 包
  const ws = new WebSocket(v.webSocketDebuggerUrl);
  ws.addEventListener('open', () => ws.send(JSON.stringify({ id: 1, method: 'Storage.getCookies', params: {} })));
  ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id === 1) { ws.close(); res(m.result.cookies); } });
});
const pick = ck.filter(c => String(c.domain).includes('jlkjy.cn'));

// ② 写临时文件（值不进命令行、不进日志）
// ③ AI 空间页面内：Network.setCookies
await cdp('Network.setCookies', { cookies: pick.map(c => ({
  name: c.name, value: c.value, domain: c.domain, path: c.path || '/',
  secure: !!c.secure, httpOnly: !!c.httpOnly, ...(c.expires > 0 ? { expires: c.expires } : {})
})) });
```

**必须 `Network.setCookies`，不许 `Storage.setCookies`** —— 后者写系统级库，空间发包时读不到（历史实测：写了 1067 条却全表现为未登录）。

## 4. 轮询答复（判据，不是等固定秒数）

```js
const p = await page.evaluate(() => {
  const bt = document.body.innerText;
  const busy = bt.indexOf('当前会话所属车繁忙') >= 0;           // 车忙：立刻判失败，不干等
  const cands = [...document.querySelectorAll('div,section,article')].filter(el => {
    const t = el.innerText || '';
    return t.indexOf('ChatGPT 说') >= 0 && t.indexOf('你说') >= 0 && t.length < 8000;
  });
  let ans = '';
  if (cands.length) {
    cands.sort((a, b) => a.innerText.length - b.innerText.length);  // 取最深的容器
    const t = cands[0].innerText; const i = t.lastIndexOf('ChatGPT 说');
    ans = t.slice(i + 'ChatGPT 说'.length).replace(/^[\s:：]+/, '').replace(/ChatGPT 可能会出错[\s\S]*$/, '').trim();
  }
  return { busy, ans, bodyLen: bt.length };
});
```

## 5. 坑表（每一条都踩过）

| 坑 | 现象 | 做法 |
|:--|:--|:--|
| AI 空间没登录态 | 打开就是「输入 User Token」 | 先灌 cookie（§3） |
| 钉死 carid | 编辑器出现、发出去无回音、超时 | 不传 carid，走根域名 |
| `/auth/login?carid=X` | 要 User Token | 弃用该入口 |
| `ego-browser nodejs -e` 传中文 | `Invalid or unexpected token` | 整段脚本 `\uXXXX` 转义成纯 ASCII，**注释也用英文** |
| `console.log` 多值/多行 | 记录被拆、解析失败 | 只 `console.log` 一条单行 JSON；stdout 与 stderr 都要扫 |
| 导航事件 | `domcontentloaded` 六十秒不提交 | `waitUntil:'commit'` 后轮询 `.ProseMirror` |
| 输入 | 逐字 dispatch 会丢字 | `keyboard.insertText`（或 ego_key 的 text） |
| 前台锁 | 直接 `node xxx.mjs` 被拒 `background_unavailable`（v1 现象） | 本机 v2 实测**直调 node 正常**；反过来走 `wscript` 隐藏启动反而挂死（270s/116s 无输出），所以默认直调 |
| 车队徽章 | 全部显示「空闲」但进去说车忙 | 徽章不可信，只认实际能否进到编辑器 |
| ego 版本升级 | 写死 `0.6.3.17` 路径失效 | `ask.mjs` 按目录名倒序取最新 `ego-browser.exe` |

## 6. 边界

- 只在 AI 空间里操作（`taskSpace`），不碰主人标签、不抢焦点、不动鼠标；用完 `task.finish({keep:[]})`。
- **不在回答、日志、报告里打印 cookie 值**；导出的临时文件用完即删。
- 一次的答复上限取 30000 字符；需要多轮就复用 `space_id`，当前实现是单轮。
- 依赖 ego 里已登录的账号；掉了要人在浏览器里重登（`ego_auth_flush` 可把登录态写回磁盘）。

## 7. 验收记录（2026-11-28 18:2x，本机）

```
原生工具路径   navigate→灌cookie→点输入框→打字→回车→轮询   answer="收到"  elapsed 8.3s
命令路径#1     node ask.mjs --prompt "只回答两个字：收到"   ok=true  elapsed 61.3s  ck=13
命令路径#2     node ask.mjs --prompt "回一个字：好"        ok=true  elapsed 92.2s  ck=13
               steps: cookies:set13 | entry:attempt1 | editor:8s | typed:6 | sent
隐藏窗口路径   ask.cmd --hidden（wscript）               两次失败：270s / 116s 被杀，无 stage/steps/space
```
