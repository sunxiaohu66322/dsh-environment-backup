# CLI 端

**状态：尚未验收，本目录只保存配置层。**

## 现状（2026-11-30 实测）

| 项 | 状态 |
|---|---|
| `dsh-profile-acp` profile | ✅ 存在，配置层已备份（`configs/acp/`） |
| ACP 客户端 / dsh-task 适配层源码 | ❌ 本机未找到独立源码树 |
| Run 账本 / 任务回传 / 自动化测试 | ❌ 未找到 |
| CLI 与 Desktop 能力差异记录 | ❌ 无 |

`configs/acp/` 里的 `package.json` 显示该 profile 的组合是
`@deepseek-ai/dsh-base` + `@deepseek-ai/dsh-acp-app` + `@local/dsh-master-rules`，
`cordis.patch.yml` 为空数组 —— 也就是**还没有任何自定义改造**。
所以"CLI 适配层"目前并不存在可备份的定制成果，不是"漏备份"。

## 为什么 `source/` 是空的

按主人的工程纪律：**不造空壳**。没找到源码就不放占位文件冒充，
`source/README.md` 里写清"要找什么、去哪找"。

## CLI 正式验收后要补进来的东西

1. `dsh-task` 适配层源码
2. ACP 客户端
3. CLI 启动 / 执行脚本
4. 模型配置适配与 Provider 切换机制
5. Preset 加载机制
6. MCP 配置与工具调用适配
7. Run 账本与任务回传
8. 自动化测试 + 修复补丁 + 测试报告
9. CLI 与 Desktop 的能力差异记录

补齐后打标签 `cli-baseline` / `cli-verified`，并写 `CHANGELOG.md` 五段。
