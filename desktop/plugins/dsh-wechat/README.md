# @local/dsh-wechat

`wechat_send` —— 把**文件**或**文本**发到微信会话（默认「文件传输助手」）的 DSH Host 工具。

## 装了什么

| 文件 | 作用 |
| :-- | :-- |
| `index.js` | Host 插件：注册 `wechat_send` 工具 + 一条 systemPrompt 路由说明；只做参数校验、拉起发送脚本、汇总结果 |
| `cordis.patch.yml` | 挂载行（含 `senderDir` / `pythonExe` 配置） |
| `verify.mjs` | 参数/argv/卡片标题的离线断言；`--live` 再加一次真实链路自检（dry-run，不发消息） |

## 设计取舍

**不重复实现发送逻辑。** 真正的驱动在
`G:\Users\Administrator\Documents\deepseek-harness\default-workspace\微信工具\wx_send.py`（+ `wxlib.py`），
插件只是薄壳：校验参数 → `spawn python wx_send.py` → 按退出码与日志判定成败。理由是那份脚本里的判据
（`CF_HDROP` + 真实 `{Ctrl}v`、`U+FFFC` 判附件、先抬前台再粘贴、清 `#32770` 残留对话框）是一整个会话
试出来的，复制成两份必然漂移。要换目录就改 `senderDir`。

## 工具行为

- 真实发送，**不是草稿**。`dryRun: true` 只自检。
- 目标会话先找侧栏，**侧栏没有就走搜索**（点名字完全相等的那个结果）；切不过去就中止，绝不错发。
- 发文件的顺序是**先文件后文本**：N 个文件 = N 条消息，文本另算一条。
- 屏幕必须解锁才能发附件；微信只是被压住/最小化（未锁屏）时文本仍可发。
- **消息输入框里有未发送草稿时会失败**（`exit 1`，日志写明原因）——不把用户打的字一起发出去。
- 失败时抛错并附上发送脚本自己的日志原文——**粘贴不了就报错，绝不把文件发到别的窗口**。
- 参数：`to`（默认 `文件传输助手`）、`files`（绝对路径数组，≤20）、`text`、`dryRun`。

## 验证

```powershell
node verify.mjs          # 纯逻辑
node verify.mjs --live   # 含真实链路 dry-run
```

`verify.mjs --live` 通过 = 插件 → python → 微信窗口这条路径是通的。真正的发送验证看
`微信工具\README.md` 第二节的回读机制（发送后要求消息列表**出现新项**，不是"列表里有这个名字"）。

## 改了要重启

`wxlib.py` / `wx_send.py` 改完**立即生效**（每次调用现场拉起 python）。
`index.js` 改完**必须重启 DSH** —— 运行时用的是启动时加载的模块，否则工具描述与参数说明停在旧版。

## 卸载

```
plugin_manager: remove_bundle  @local/dsh-wechat
```
