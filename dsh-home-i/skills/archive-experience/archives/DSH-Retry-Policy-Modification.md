---
type: system
title: DSH-Retry-Policy-Modification
date: 2026-09-06
tags: dsh, retry, xunfei, configuration
author: dsh-agent
---

# DSH 重试机制修改经验

## 修改内容

### 1. 修改文件

**`E:\NodePackages\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai\dsh-llm-retry\lib\index.js`**
```javascript
function localDelay(config, retry, random) {
    // Linear backoff for Xunfei API: initialDelayMs + (retry - 1) * step
    const step = config.initialDelayMs;
    const linear = Math.min(config.initialDelayMs + (retry - 1) * step, config.maxDelayMs);
    return Math.min(linear, config.maxDelayMs);
}
```

**`E:\NodePackages\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai\dsh-repeat-tool-reminder\lib\index.js`**
- `DEFAULT_MAX_RETRIES = 15` (从 5 改为 15)
- `DEFAULT_INITIAL_DELAY_MS = 1000` (从 500 改为 1000)
- `DEFAULT_MAX_DELAY_MS = 30000` (从 10000 改为 30000)
- `DEFAULT_JITTER_RATIO = 0` (从 0.1 改为 0)
- 添加错误代码到重试列表："11210", "AUTH", "CONNECTION", "NETWORK", "UNKNOWN"

### 2. 配置文件修改

**`F:\Users\Administrator\.dsh\settings.yaml`**
```yaml
llm-pi-ai:
  providers:
    xop3qwencodernext:
      retryPolicy:
        mode: normal
        maxRetries: 15
        retryableCodes:
          - EMPTY_RESPONSE
          - RATE_LIMIT
          - SERVER
          - TIMEOUT
          - TRANSPORT
          - "11210"
          - "AUTH"
          - "CONNECTION"
          - "NETWORK"
          - "UNKNOWN"
        backoff:
          initialDelayMs: 1000
          maxDelayMs: 30000
          jitterRatio: 0
```

## 修改原因

- **Xunfei API 按次计费**，需要增加重试次数以确保调用成功
- **线性增长延迟**比指数增长更适合按次计费的 API
- **添加 "11210" 错误代码**（authorization failed）到重试列表

## 验证方法

1. 重启 DSH
2. 触发 Xunfei API 调用失败
3. 观察重试行为：
   - 重试次数达到 15 次
   - 延迟时间线性增长 (1000ms, 2000ms, 3000ms...)
   - "authorization failed" 错误会被重试

## 相关文件

- **DSH 源码库**: `J:\AI-Workspace\E-Moved\deepseek-harness\`
- **DSH 安装目录**: `E:\NodePackages\node_modules\@deepseek-ai\dsh\`
- **用户配置**: `F:\Users\Administrator\.dsh\`
