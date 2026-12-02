---
type: system
title: "modsearch 插件安装与配置记录"
date: "2026-09-06"
tags: [dsh, plugin, modsearch, search, firecrawl, tavily]
author: dsh-agent
---

# modsearch 插件安装与配置记录 (2026-09-06)

## 安装概述

成功安装并注册 modsearch 插件到 DeepSeek Harness (DSH)。

## 安装步骤

### 1. 插件安装
```bash
# 插件已安装到
F:\Users\Administrator\.dsh\profiles\web\node_modules\@liustack\modsearch
```

### 2. Cordis 配置
配置文件：`F:\Users\Administrator\.dsh\profiles\web\cordis.patch.yml`
```yaml
- id: modsearch
  name: '@liustack/modsearch'
```

### 3. 搜索引擎引擎配置
配置文件：`F:\Users\Administrator\.modsearch\config.json`
```json
{
  "tavily": {
    "apiKey": "REDACTED_SECRET"
  }
}
```

## 搜索引擎状态

| 引擎 | 状态 | 免费额度 | 配置要求 |
|------|------|----------|----------|
| Firecrawl (默认) | ✅ READY | 1000/月 | 无需配置 |
| Tavily | ✅ READY | 1000/月 | API key 已配置 |
| antigravity-cli | ❌ not set | 免费 | 需安装 agy |
| exa | ❌ not set | $10/月 | 需配置 API key |
| grok-cli | ❌ not set | 依赖 SuperGrok | 需安装 grok |

## 使用策略

- **默认使用 Firecrawl 免注册通道** - 无需 API key，无需注册账号
- **自动故障转移** - Firecrawl 失败时自动切换到 Tavily
- **正常聊天即可** - 提出需要查证的问题或给出链接，插件自动触发

## 测试验证

### 测试用例 1: "modsearch plugin Firecrawl Tavily 搜索测试"
- Firecrawl 返回 8 个结果，包括 GitHub 仓库、比较文章等

### 测试用例 2: "Node.js 当前 LTS 版本 2026"
- Firecrawl 返回 8 个结果
- 正确返回 Node.js 24 (Krypton) 为当前 LTS 版本

### 测试用例 3: "GitHub 最热门的开源项目 2026"
- Firecrawl 返回 8 个结果
- 正确返回 GitHub 热门项目榜单

## 相关文件

- 插件目录：`F:\Users\Administrator\.dsh\profiles\web\node_modules\@liustack\modsearch`
- 配置文件：`F:\Users\Administrator\.dsh\profiles\web\cordis.patch.yml`
- 用户配置：`F:\Users\Administrator\.modsearch\config.json`

## 参考资料

- [modsearch GitHub](https://github.com/liustack/modsearch)
- [Firecrawl Keyless](https://www.firecrawl.dev/blog/firecrawl-keyless-launch)
- [Tavily API](https://tavily.com/)

## 备注

插件安装后无需任何额外配置即可使用。两个引擎（Firecrawl 和 Tavily）都处于 READY 状态，可以正常使用。
