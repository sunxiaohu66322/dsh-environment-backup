# 模型 Provider / 路由配置

## 文件

- `settings-legacy.yaml` —— 33 KB，Provider 注册表：每个 provider 的 `name` / `baseURL` / 模型名 /
  `apiKeyEnv`（**环境变量名**，不是密钥本体）/ `credentialRef`（**凭据引用名**，不是密钥本体）。
- `../desktop/profiles/desktop/cordis.patch.yml` —— 实际生效的模型路由、context 大小、
  token 预算、角色路由（role-router）等。

## 已做脱敏

`settings-legacy.yaml` 里**只有引用名**，没有明文密钥：

```yaml
apiKeyEnv: XOP3QWENCODERNEXT_API_KEY      # 环境变量名
credentialRef: CODEARTS_ACCOUNT_0F33E8BD  # 凭据库里的键名
```

真正的密钥在 `%DSH_HOME%\.credentials.yaml`（37 KB）与 `%DSH_HOME%\.env`，
**这两个文件不进 Git，任何情况下都不进**。

## 恢复步骤

1. 复制 `settings-legacy.yaml` 到 `%DSH_HOME%\settings-legacy.yaml`（若目标不存在）。
2. 复制 `../shared/common-assets/cordis.patch.yml` 到 `%DSH_HOME%\cordis.patch.yml`。
3. 复制 `../desktop/profiles/desktop/cordis.patch.yml` 到 `%DSH_HOME%\profiles\desktop\cordis.patch.yml`。
4. **手工重建凭据**：按 `settings-legacy.yaml` 里出现的每个 `apiKeyEnv` / `credentialRef`，
   在新机器上重新填 `.env` 与 `.credentials.yaml`（或走 DSH 设置界面重新登录各 provider）。
5. 重启 DSH，在设置里确认 provider 列表与模型可用。

## 环境变量清单（按名字恢复，不要写进 Git）

`settings-legacy.yaml` 与 profile patch 里出现的变量名（恢复时逐个填值）：

- `XOP3QWENCODERNEXT_API_KEY`
- `OPENCODE_GO2_API_KEY`
- `WB_API_KEY`
- `COMMAND_API_KEY`

其余 provider 走 `credentialRef` 形式（`CODEARTS_*` / `TRAE_*` / `RACCOON_*` / `QODER_*` /
`MINIMAX_*` / `LOOMY_*` / `CLINE_*` / `WORKBUDDY_*` / `BUDDY_*` / `ZCODE_*`），
由 DSH 的凭据库管理，重新登录即可生成。
