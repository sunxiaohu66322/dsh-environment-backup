"""CodeGraph 真实用量审计（zstd 多帧流式解压，低内存）。

用法: python cg-audit.py [days]

注意: DSH 会话日志 session.v4.jsonl.zstd 是 **多帧 zstd**。
Node zlib.zstdDecompressSync 只解第一帧（往往只有 header），会给出假的 0。
必须用 zstandard.ZstdDecompressor().stream_reader() 逐块流式读。
"""
import io
import json
import os
import sys
import time
from collections import Counter
from datetime import datetime, timezone

import zstandard as zstd

ROOT = r'I:\DSHHome-rc3\sessions'
DAYS = max(1, int(sys.argv[1]) if len(sys.argv) > 1 else 30)
CUTOFF = time.time() - DAYS * 86400
NEEDLE = b'codegraph_explore'

# 只数「真正的工具调用」：tool/call 行里 name 命中 codegraph_explore（含 MCP 前缀写法）。
# 不算 assistant 推理、tool/result 正文、write 参数里提到这个词 —— 抽查实测会虚高 4 倍。
NAME_VARIANTS = (b'"name":"codegraph_explore"', b'"name": "codegraph_explore"',
                 b'"name":"mcp__codegraph__codegraph_explore"',
                 b'"name": "mcp__codegraph__codegraph_explore"')


def is_real_call(line):
    if NEEDLE not in line:
        return False
    if b'"type":"tool/call"' not in line and b'"type": "tool/call"' not in line:
        return False
    return any(v in line for v in NAME_VARIANTS)


def iter_logs(root, depth=0):
    if depth > 6:
        return
    try:
        entries = list(os.scandir(root))
    except OSError:
        return
    for e in entries:
        if e.is_dir():
            yield from iter_logs(e.path, depth + 1)
        elif e.is_file() and e.name.endswith('.jsonl.zstd'):
            yield e.path


def count_file(path, by_day, sessions):
    """流式解压，按行判工具调用；返回 (调用数, 最后时间ms, 解压字节数)。"""
    calls = 0
    last_ms = 0
    total_bytes = 0
    tail = b''
    with open(path, 'rb') as fh:
        reader = zstd.ZstdDecompressor().stream_reader(io.BufferedReader(fh))
        while True:
            chunk = reader.read(1 << 20)
            if not chunk:
                break
            total_bytes += len(chunk)
            buf = tail + chunk
            lines = buf.split(b'\n')
            tail = lines.pop()  # 未闭合的最后一段留给下一块
            for line in lines:
                if not any(m in line for m in NAME_VARIANTS):
                    continue
                if not is_real_call(line):
                    continue
                calls += 1
                # 时间取行内 time/createdAt/timestamp，毫秒或秒
                t_ms = 0
                for key in (b'"time":', b'"createdAt":', b'"timestamp":'):
                    i = line.find(key)
                    if i >= 0:
                        j = i + len(key)
                        while j < len(line) and line[j] in b' \t':
                            j += 1
                        k = j
                        while k < len(line) and 48 <= line[k] <= 57:
                            k += 1
                        if k > j:
                            v = int(line[j:k])
                            t_ms = v if v > 10 ** 12 else v * 1000
                            break
                if t_ms > last_ms:
                    last_ms = t_ms
                if t_ms:
                    day = datetime.fromtimestamp(t_ms / 1000, timezone.utc).astimezone().isoformat()[:10]
                    by_day[day] += 1
        # 收尾残留行（日志最后一行可能无换行）
        line = tail
        if any(m in line for m in NAME_VARIANTS) and is_real_call(line):
            calls += 1
    if calls:
        sessions[os.path.basename(os.path.dirname(path))] = calls
    return calls, last_ms, total_bytes


def main():
    scanned = skipped = errors = calls = 0
    decompressed_bytes = 0
    last_ms = 0
    by_day = Counter()
    sessions = {}
    for path in iter_logs(ROOT):
        try:
            if os.stat(path).st_mtime < CUTOFF:
                skipped += 1
                continue
        except OSError:
            errors += 1
            continue
        scanned += 1
        try:
            c, t, b = count_file(path, by_day, sessions)
        except Exception:
            errors += 1
            continue
        calls += c
        decompressed_bytes += b
        if t > last_ms:
            last_ms = t
    out = {
        'windowDays': DAYS,
        'scannedFiles': scanned,
        'skippedOlderFiles': skipped,
        'decompressErrors': errors,
        'decompressedMB': round(decompressed_bytes / 1048576, 1),
        'totalCalls': calls,
        'sessionsWithCalls': len(sessions),
        'lastCallAt': datetime.fromtimestamp(last_ms / 1000).astimezone().isoformat() if last_ms else None,
        'byDay': dict(sorted(by_day.items())),
        'topSessions': sorted(sessions.items(), key=lambda x: -x[1])[:12],
        'method': 'zstd multiframe stream_reader; tool/call lines with name=codegraph_explore only',
    }
    print(json.dumps(out, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
