"""把会话存档里的真实 token 用量加出来，按天汇总，算命中率与 AFP。

用法：python _usage_totals.py
口径：扣费 token = inputTokens + cacheReadTokens + cacheWriteTokens + outputTokens
      （火山套餐里缓存命中不打折，所以三段输入全算全额）
"""
import collections
import datetime
import glob
import json
import os

import zstandard

SESSION_GLOB = r"I:\DSHHome\sessions\**\session.jsonl.zstd"
AFP_PER_MILLION = 1.25  # deepseek-v4.1-flash 限时系数（10-30 18:00 前）


def harvest(obj):
    """从任意 JSON 结构里捞出用量块。"""
    if isinstance(obj, dict):
        if "cacheReadTokens" in obj or ("inputTokens" in obj and "outputTokens" in obj):
            yield obj
        for value in obj.values():
            yield from harvest(value)
    elif isinstance(obj, list):
        for value in obj:
            yield from harvest(value)


def main():
    files = sorted(glob.glob(SESSION_GLOB, recursive=True))
    size_mb = sum(os.path.getsize(f) for f in files) // 1048576
    print(f"存档文件 {len(files)} 个，共 {size_mb} MB")

    by_day = collections.defaultdict(collections.Counter)
    decompressor = zstandard.ZstdDecompressor()
    for path in files:
        try:
            with open(path, "rb") as handle:
                text = decompressor.stream_reader(handle).read().decode("utf-8", "replace")
        except Exception as error:  # noqa: BLE001 - 读不动就跳过，别中断整轮
            print("FAIL", path, error)
            continue
        for line in text.split("\n"):
            if "Tokens" not in line:
                continue
            try:
                record = json.loads(line)
            except ValueError:
                continue
            stamp = record.get("time")
            day = (
                datetime.datetime.fromtimestamp(stamp / 1000).strftime("%Y-%m-%d")
                if isinstance(stamp, (int, float))
                else "(无时间)"
            )
            for block in harvest(record):
                fresh = block.get("inputTokens", 0) or 0
                cached = block.get("cacheReadTokens", 0) or 0
                written = block.get("cacheWriteTokens", 0) or 0
                out = block.get("outputTokens", 0) or 0
                calls = block.get("calls", 0) or 0
                if fresh == cached == written == out == 0:
                    continue
                counter = by_day[day]
                counter["fresh"] += fresh
                counter["cached"] += cached
                counter["written"] += written
                counter["out"] += out
                counter["calls"] += calls

    header = f"{'日期':<12}{'扣费token':>16}{'未缓存':>13}{'缓存命中':>14}{'输出':>11}{'命中率':>8}{'AFP@1.25':>11}"
    print(header)
    total = collections.Counter()
    days = 0
    for day in sorted(by_day):
        counter = by_day[day]
        billed = counter["fresh"] + counter["cached"] + counter["written"] + counter["out"]
        prompt = counter["fresh"] + counter["cached"] + counter["written"]
        hit = counter["cached"] / prompt if prompt else 0
        afp = billed * AFP_PER_MILLION / 10000
        for key in counter:
            total[key] += counter[key]
        if billed > 0:
            days += 1
        print(
            f"{day:<12}{billed:>16,}{counter['fresh']:>13,}{counter['cached']:>14,}"
            f"{counter['out']:>11,}{hit * 100:>7.1f}%{afp:>11,.0f}"
        )

    billed = total["fresh"] + total["cached"] + total["written"] + total["out"]
    prompt = total["fresh"] + total["cached"] + total["written"]
    hit = total["cached"] / prompt if prompt else 0
    print("-" * 92)
    print(
        f"{'合计':<12}{billed:>16,}{total['fresh']:>13,}{total['cached']:>14,}"
        f"{total['out']:>11,}{hit * 100:>7.1f}%{billed * AFP_PER_MILLION / 10000:>11,.0f}"
    )
    days = max(days, 1)
    afp_total = billed * AFP_PER_MILLION / 10000
    print(f"有量天数 {days}｜日均扣费token {billed // days:,}｜日均 AFP {afp_total / days:,.0f}")
    print(f"套餐 100,000 AFP 可撑 {100000 / (afp_total / days):.1f} 天")


if __name__ == "__main__":
    main()
