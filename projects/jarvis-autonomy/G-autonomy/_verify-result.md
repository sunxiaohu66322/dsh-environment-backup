# G 组独立核验结果

- 时间：2026-11-30T05:34:50.386Z
- node：v24.21.0

## 1. T16 校准器自测

**23/23 通过**

- PASS 基线可解析（locked/adjustable/calibration_rules）
- PASS CR1 有产物→READY
- PASS CR1 无产物→REJECT
- PASS CR2 超时→retryable
- PASS CR2 权限→needs_human
- PASS CR2 同方案3次→change_plan
- PASS CR2 累计5次→needs_human
- PASS CR2 文件不存在→needs_fix
- PASS CR2 连接被拒→external
- PASS CR4 change_plan 触发版本递增 V1→V2
- PASS CR5 哈希一致→ACCEPT
- PASS CR5 哈希不一致→VOID
- PASS CR6 触及locked→major
- PASS CR6 未触及→minor
- PASS CR8 无偏离
- PASS CR8 计划空转3次→偏离
- PASS CR8 违反约束→偏离
- PASS CR8 无关任务→偏离
- PASS 未知事件被拒
- PASS 记录型事件不判定
- PASS 指纹稳定
- PASS 指纹随方案变
- PASS CR7 规划建议与约束冲突被拒

## 2. 端口探活

| 端口 | 监听 |
|:--|:--|
| 9134 | ✅ |
| 18099 | ✅ |
| 18180 | ❌ |
| 18181 | ✅ |
| 18190 | ✅ |
| 18799 | ❌ |
| 18999 | ✅ |
| 35668 | ❌ |

## 3. 健康接口

- **task18190**：HTTP 200 → {"ok":true,"service":"unified-task-service","version":"1.1","port":18190,"truth_source":"http://127.0.0.1:9134","ledger":"D:\\DSH_Cache\\cache\\tmp\\team-workspace-v2\\C-task\\ledger.db","runs":68,"artifacts":17,"upstrea
- **caps18190**：HTTP 200 → {"ok":true,"service":"unified-task-service","version":"1.1","truth_source":"http://127.0.0.1:9134","ledger":"D:\\DSH_Cache\\cache\\tmp\\team-workspace-v2\\C-task\\ledger.db","contract":{"execution_completed_neq_accepted"
- **board18181**：HTTP 200 → "<!DOCTYPE html>\n<html lang=\"zh-CN\">\n<head>\n<meta charset=\"utf-8\">\n<title>AI Team Workspace — 任务看板 v1.1</title>\n<style>\n:"
- **omb18999**：HTTP 200 → {"app":"openmausbot","version":"0.1.182","pid":26516,"static":false,"capabilities":{"guardedMessages":1,"guardedRequests":1,"guardedFullAccess":1,"guardedOnBehalfOf":1},"box":"off","doctor":{"at":"2026-11-29T15:18:14.933

## 4. 依赖缺失核查

- ❌ 缺失 `J:\dsh-022rc3\node_modules\koffi\package.json`
- ❌ 缺失 `J:\dsh-022rc3\node_modules\undici\package.json`
- ✅ 存在 `J:\dsh-022rc3\packages\web\web-fetch-http\node_modules\undici\index.js`
- ✅ 存在 `J:\dsh-022rc3\packages\subprocess\win32-process\node_modules\koffi\package.json`
