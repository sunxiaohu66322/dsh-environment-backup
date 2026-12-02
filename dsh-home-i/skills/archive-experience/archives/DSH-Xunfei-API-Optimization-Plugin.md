---
type: config
title: DSH-Xunfei-API-Optimization-Plugin
date: 2026-09-06
tags: dsh, plugin, xunfei, optimization
author: dsh-agent
---

# DSH Xunfei API 优化插件

## 插件信息

- **插件名称**: `@deepseek-ai/dsh-llm-xunfei-optimize`
- **源码位置**: `J:\AI-Workspace\E-Moved\deepseek-harness\packages\llm\llm-xunfei-optimize\`
- **安装位置**: `F:\Users\Administrator\.dsh\profiles\web\node_modules\@deepseek-ai\dsh-llm-xunfei-optimize\`

## 核心原则

1. **SINGLE DIALOGUE OPTIMIZATION**（主要关注）
   - 在单次对话轮次中，包含所有相关上下文和需求
   - 提供完整指令在一条消息中，而不是多轮
   - 示例：不要"列出文件"然后"分析它们"，而是"列出并分析文件"

2. **PARALLEL TASK DISPATCH**
   - 如果多个独立任务需要 API 调用，一起分发
   - 每个任务由模型独立处理
   - 示例："任务1: xxx. 任务2: yyy. 任务3: zzz."

3. **NO PRE/POST PROCESSING**
   - 不要添加总结 agent 或预过滤器增加延迟
   - 不要排队等待更多请求的批量任务
   - 一次发送优化后的内容直接 API 调用

4. **LOCAL MODEL FOR SIMPLE TASKS**（可选）
   - 简单任务（文件列表、基本信息）→ Ollama 本地模型（免费）
   - 复杂推理任务 → 主 API 模型

## 安装步骤

1. **编译插件**：
   ```bash
   cd J:\AI-Workspace\E-Moved\deepseek-harness\packages\llm\llm-xunfei-optimize
   pnpm install
   pnpm build
   ```

2. **安装到 DSH**：
   ```bash
   cd F:\Users\Administrator\.dsh\profiles\web
   pnpm add file:../J:\AI-Workspace\E-Moved\deepseek-harness\packages\llm\llm-xunfei-optimize
   ```

3. **在 preset 中注册**：
   编辑 `F:\Users\Administrator\.dsh\.agent-presets\xunfei-optimized\agent.cordis.yml`
   ```yaml
   # Xunfei API optimization plugin
   - id: llm-xunfei-optimize
     name: '@deepseek-ai/dsh-llm-xunfei-optimize'
     config:
       enabled: true
       useLocalModel: true
       localModelUrl: "http://127.0.0.1:11434"
   ```

## 使用方式

```bash
dsh --profile xunfei-optimized "your task"
```

## 相关文件

- **源码库**: `J:\AI-Workspace\E-Moved\deepseek-harness\`
- **DSH 安装目录**: `E:\NodePackages\node_modules\@deepseek-ai\dsh\`
- **用户配置**: `F:\Users\Administrator\.dsh\`

## 归档说明

这次的踩坑链条（Preset≠Plugin、双副本、11210、`cordis.patch.yml` 方案）本身就是一条"经验胶囊"，建议用 `archive-experience` Skill 归档到 Obsidian。
