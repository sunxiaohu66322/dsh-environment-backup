# -*- coding: utf-8 -*-
r"""DSH 每日缓存/日志清理（B2/B5 落地）· 2026-11-26
清两类：>7天的 DSH 临时文件、>7天的业务日志。分批删除，绝不全量 rm。
日志：D:\DSH_Cache\logs\cache-clean.log（人读单轨，小工具简配）

2026-11-30 事故修复（第二版，加固）：
  事故：D:\DSH_Cache\cache\tmp 下存在 junction 指向 J:\dsh-022rc3\node_modules，
  os.walk 的 followlinks=False 拦不住 Windows junction（它不是 symlink），
  脚本顺链接进入代码仓库，按 mtime>7天 删掉 1010 个包目录的文件（12.5万文件/3.09GB）。

加固点（四层）：
  1. 遍历剪枝：任何重解析点（junction / symlink / mount point）一律不进入。
     判定用 lstat 的 FILE_ATTRIBUTE_REPARSE_POINT，不依赖 os.path.isjunction
     是否存在（旧版软回退 False 会让保护静默失效）。
  2. 删除前兜底：realpath(目标) 必须仍在本次授权的 ROOT 之内，否则拒绝删除。
  3. 授权白名单：ROOT 只能来自 TARGETS 常量，且"删除全部后缀"的目录单独列明，
     不在白名单内的目录不接受。
  4. 所有跳过/拒绝都写日志，便于事后审计。
"""
import os, time, datetime, stat

LOG = r'D:\DSH_Cache\logs\cache-clean.log'
CUTOFF = time.time() - 7 * 86400

# 授权清理根目录（唯一来源，不接受外部传入）
TARGETS = (
    r'D:\DSH_Cache\cache\tmp',
    r'G:\Users\Administrator\Documents\deepseek-harness\default-workspace\logs',
    r'G:\Users\Administrator\Documents\deepseek-harness\default-workspace\日志中心\logs',
)
# 这些根目录下"所有后缀"都视为临时文件；其余根目录只删 SUFFIX 内的
# 2026-11-30 收窄：原先 tmp 根下"所有后缀"全删，会连工作产物一起清掉
# （G 组证据、team-workspace-v2 等都在 tmp 下）。改为：tmp 也只删 SUFFIX。
ALL_SUFFIX_ROOTS = frozenset()
SUFFIX = ('.log', '.jsonl', '.tmp')

# 永不删除的保护前缀（工作产物、证据、交付物常落在这里）
PROTECTED_PREFIXES = (
    r'D:\DSH_Cache\cache\tmp\team-workspace-v2',
    r'D:\DSH_Cache\cache\tmp\g-autonomy',
)

# 重解析点属性：junction / 符号链接 / 挂载点都带这个位
_REPARSE = getattr(stat, 'FILE_ATTRIBUTE_REPARSE_POINT', 0x400)

freed = 0; n = 0; errs = 0; skipped_links = 0; refused = 0


def log(msg):
    try:
        os.makedirs(os.path.dirname(LOG), exist_ok=True)
        with open(LOG, 'a', encoding='utf-8') as f:
            f.write('%s %s\n' % (datetime.datetime.now().strftime('%Y-%m-%d %H:%M:%S'), msg))
    except OSError:
        pass


def is_reparse_point(p):
    """是否重解析点（junction/symlink/mount）。判定失败时保守返回 True（不进入）。

    不依赖 os.path.isjunction 的可用性：直接看 lstat 的文件属性位，
    Windows 上对所有重解析类型都成立。
    """
    try:
        st = os.lstat(p)
    except OSError:
        return True
    if stat.S_ISLNK(st.st_mode):
        return True
    return bool(getattr(st, 'st_file_attributes', 0) & _REPARSE)


def inside(child_real, root_real):
    """child_real 是否在 root_real 内部（含相等）。"""
    if child_real == root_real:
        return True
    return child_real.startswith(root_real + os.sep)


def clean_root(root):
    global freed, n, errs, skipped_links, refused
    if not os.path.isdir(root):
        return
    if root not in TARGETS:
        log('拒绝：未授权根目录 %s' % root)
        return
    root_real = os.path.realpath(root)
    all_suffix = root in ALL_SUFFIX_ROOTS
    root_freed = 0; root_n = 0

    for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
        # 第一层：剪枝，重解析点目录绝不进入
        kept = []
        for d in dirnames:
            full = os.path.join(dirpath, d)
            if is_reparse_point(full):
                skipped_links += 1
                log('跳过重解析点(目录): %s' % full)
                continue
            kept.append(d)
        dirnames[:] = kept

        for name in filenames:
            p = os.path.join(dirpath, name)
            # 第二层：删除前兜底，真实路径必须仍在授权根内
            try:
                rp = os.path.realpath(p)
            except OSError:
                errs += 1
                continue
            if not inside(rp, root_real):
                refused += 1
                log('拒绝越界删除: %s -> %s (根 %s)' % (p, rp, root_real))
                continue
            _lr = rp.lower()
            if any(_lr.startswith(_pp.lower()) for _pp in PROTECTED_PREFIXES):
                refused += 1
                continue
            try:
                st = os.stat(p)
                if st.st_mtime > CUTOFF:
                    continue
                if not (all_suffix or name.lower().endswith(SUFFIX)):
                    continue
                sz = st.st_size
                os.remove(p)
                freed += sz; n += 1; root_n += 1; root_freed += sz
                if n % 50 == 0:
                    time.sleep(0.2)  # 分批，不抢 IO
            except OSError:
                errs += 1

    log('根 %s: 删 %d 个, %.2f GB' % (root, root_n, root_freed / 1073741824.0))


log('--- 开始清理 ---')
for _root in TARGETS:
    clean_root(_root)
log('完成: 删 %d 个, 释放 %.2f GB, 错误 %d, 跳过重解析点 %d, 拒绝越界 %d'
    % (n, freed / 1073741824.0, errs, skipped_links, refused))
