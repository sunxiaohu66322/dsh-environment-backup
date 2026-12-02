---
type: experience
title: DSH-Plugin-Registration-Experience
date: 2026-09-06
tags: dsh, plugin, registration, troubleshooting, experience
author: dsh-agent
---

# DSH 插件注册标准流程经验归档

## 关键教训

1. **插件 ≠ Preset** — Preset 是 Agent 预设，不是插件，这是历史踩坑点
2. **注册用 cordis.patch.yml** — 而非改源码 package.json，重装插件后配置不丢
3. **插件存在源码和安装副本两份** — 分别在 deepseek-harness 和 .dsh\profiles\web\node_modules
4. **验证以网页插件列表为准** — 不要让 agent 替你"确认"
5. **归档 Skill 不是插件** — Skill 是 Markdown 文件，零代码，给 Agent 注入流程知识

## 执行步骤回顾

1. **确认插件产物存在**：`lib/index.js` 和合法 `package.json`
2. **确认安装副本**：检查 `F:\Users\Administrator\.dsh\profiles\web\node_modules\@deepseek-ai\`
3. **读 cordis.patch.yml 现有内容**，**模仿现有格式**追加 loader 配置
4. **提示用户重启 DSH**，在网页 UI 设置 → 插件列表中肉眼验证
5. **失败处理**：读取 DSH 启动日志中关于该插件的报错**原文**，只针对报错行修复

## 交付格式（5 行以内）

- **改动文件**：`F:\Users\Administrator\.dsh\profiles\web\cordis.patch.yml`
- **loader 指向**：`file:J:/AI-Workspace/E-Moved/deepseek-harness/packages/llm/llm-xunfei-optimize`
- **验证方法**：重启 DSH → 设置 → 插件列表

## 相关文件

- **DSH 源码库**: `J:\AI-Workspace\E-Moved\deepseek-harness\`
- **插件安装副本**: `F:\Users\Administrator\.dsh\profiles\web\node_modules\`
- **注册配置文件**: `F:\Users\Administrator\.dsh\profiles\web\cordis.patch.yml`

## 经验总结

DSH 插件注册流程已固化为 `dsh-plugin-register` skill。关键是：
- 插件 ≠ Preset
- 注册用 `cordis.patch.yml` 而非改源码 `package.json`
- 插件存在源码和安装副本两份
- 验证以网页插件列表为准
