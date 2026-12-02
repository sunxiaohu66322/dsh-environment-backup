# -*- coding: utf-8 -*-
"""DSH 每日缓存/日志清理（B2/B5 落地）· 2026-11-26
清两类：>7天的 DSH 临时文件、>7天的业务日志。分批删除，绝不全量 rm。
日志：D:\DSH_Cache\logs\cache-clean.log（人读单轨，小工具简配）
"""
import os, time, datetime

NOWIN = getattr(__import__('subprocess'), 'CREATE_NO_WINDOW', 0)  # noqa
LOG = r'D:\DSH_Cache\logs\cache-clean.log'
CUTOFF = time.time() - 7 * 86400
TARGETS = [
    r'D:\DSH_Cache\cache\tmp',
    r'G:\Users\Administrator\Documents\deepseek-harness\default-workspace\logs',
    r'G:\Users\Administrator\Documents\deepseek-harness\default-workspace\日志中心\logs',
]
SUFFIX = ('.log', '.jsonl', '.tmp')
freed = 0; n = 0; errs = 0

def log(msg):
    try:
        os.makedirs(os.path.dirname(LOG), exist_ok=True)
        with open(LOG, 'a', encoding='utf-8') as f:
            f.write('%s %s\n' % (datetime.datetime.now().strftime('%Y-%m-%d %H:%M:%S'), msg))
    except OSError:
        pass

log('--- 开始清理 ---')
for root in TARGETS:
    if not os.path.isdir(root):
        continue
    for dirpath, dirnames, filenames in os.walk(root):
        for name in filenames:
            p = os.path.join(dirpath, name)
            try:
                st = os.stat(p)
                if st.st_mtime > CUTOFF:
                    continue
                if not (name.lower().endswith(SUFFIX) or root.endswith('tmp')):
                    continue
                sz = st.st_size
                os.remove(p)
                freed += sz; n += 1
                if n % 50 == 0:
                    time.sleep(0.2)  # 分批，不抢 IO
            except OSError:
                errs += 1
log('完成: 删 %d 个, 释放 %.2f GB, 错误 %d' % (n, freed / 1073741824.0, errs))
