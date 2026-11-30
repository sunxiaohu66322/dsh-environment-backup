# MCP Server 配置

MCP 不单独存一份配置文件，它写在 **cordis.patch.yml** 的 `insert` 块里，
由 `@deepseek-ai/dsh-mcp-client` 拉起。恢复时直接用仓库里的 patch 文件即可。

| 文件 | 作用 |
|---|---|
| `../shared/common-assets/cordis.patch.yml` | **家级** patch：MCP server 定义在这里（codegraph / craft / agent-desktop） |
| `../desktop/profiles/desktop/cordis.patch.yml` | **profile 级** patch：63 KB，插件开关、模型路由、提示词注入全在这 |

## 当前挂载的 MCP Server（家级 patch 实测）

| id | serverName | 传输 | 命令 | 说明 |
|---|---|---|---|---|
| `mcp-codegraph` | `codegraph` | stdio | `node.exe E:\NodePackages\node_modules\@colbymchenry\codegraph\npm-shim.js serve --mcp` | 代码知识图（每项目一个 `.codegraph/`） |
| `mcp-craft-anything` | `craft` | stdio | `J:\AI\craft-anything\craft-anything-cli.exe mcp --deep --project ...` | 逆向工程引擎，321 工具，默认只开 38 |
| `mcp-agent-desktop` | `agent-desktop` | stdio | `E:\NodePackages\node_modules\agent-desktop\bin\agent-desktop-win32-x64.exe mcp` | Windows UIA 无障碍树，67 工具 |

## 恢复注意

1. **路径要按新机器改**：上面三条命令里的 `E:\NodePackages`、`J:\AI\craft-anything` 都是本机绝对路径。
2. **先装包再挂载**：`npm i -g agent-desktop`、`npm i -g @colbymchenry/codegraph`。
3. **Craft 的 `--deep`** 决定深读工具开不开，不带就只有浅层工具。
4. 三个 server 都用 stdio，不需要端口；`toolCallTimeoutMs` 见原文件。

## 环境变量

MCP 相关没有独立密钥文件。模型侧的 `apiKeyEnv` 见 `../models/README.md`。
