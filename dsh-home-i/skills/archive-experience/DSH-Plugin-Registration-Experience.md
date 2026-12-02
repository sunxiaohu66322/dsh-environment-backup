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
4. **验证以网页插件列表为准** — 不要让 agent 替你\
