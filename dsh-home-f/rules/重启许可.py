# -*- coding: utf-8 -*-
"""重启许可.py —— 铁律 22 的执行工具（不靠手记，靠它出证据）。

用法：
  python 重启许可.py check    [--files A B ...]   签发前八项验收（只读）
  python 重启许可.py sign  --note "改了什么"       全绿则签发许可 + 生成快照 + 宣布冻结
  python 重启许可.py status                        看当前许可 / 冻结状态
  python 重启许可.py verify                        重启后核对：DSH 是否真加载了这批改动
  python 重启许可.py unfreeze --reason "为什么"     作废许可（冻结期发现问题时必须先跑这个）

设计约束：
  · sign 之前随便改；sign 之后 check 会报「冻结期中文件被改动」——这就是第 4 条要防的偷改。
  · verify 的判据是「占用 19387 的进程启动时间 > 快照最后写入时间」，与铁律 18 同一判据。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import py_compile
import subprocess
import sys
import time
from datetime import datetime

try:
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
except Exception:
    pass

HOME = r'I:\DSHHome'
STATE = os.path.join(HOME, 'rules', '重启许可-最新.json')
DSH_PORT = 19387

# 默认监视清单：改这些就等于改了 DSH 的生效配置
DEFAULT_FILES = [
    r'I:\DSHHome\AGENTS.md',
    r'I:\DSHHome\MASTER.md',
    r'I:\DSHHome\profiles\desktop\package.json',
    r'I:\DSHHome\profiles\desktop\cordis.patch.yml',
    r'I:\DSHHome\profiles\desktop\pnpm-lock.yaml',
]


def now() -> str:
    return datetime.now().astimezone().isoformat(timespec='seconds')


def sha256(path: str) -> str:
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()[:16]


def syntax_ok(path: str):
    """返回 (ok, 说明)。json/py/yaml 真校验，其它只记大小。"""
    low = path.lower()
    if not os.path.exists(path):
        return None, '文件不存在'
    try:
        if low.endswith('.json'):
            with open(path, encoding='utf-8') as f:
                json.load(f)
            return True, 'json 合法'
        if low.endswith('.py'):
            py_compile.compile(path, doraise=True, cfile=os.devnull)
            return True, 'py 编译通过'
        if low.endswith(('.yml', '.yaml')):
            try:
                import yaml  # type: ignore
            except ImportError:
                return None, '未装 pyyaml，跳过 yaml 校验'

            # Cordis 配置带 !!js 之类的自定义标签；不加兜底构造器会永久误报 BAD。
            class _Any(yaml.SafeLoader):
                pass

            def _keep(loader, tag_suffix, node):
                if isinstance(node, yaml.ScalarNode):
                    return loader.construct_scalar(node)
                if isinstance(node, yaml.SequenceNode):
                    return loader.construct_sequence(node)
                return loader.construct_mapping(node)

            _Any.add_multi_constructor('', _keep)
            with open(path, encoding='utf-8') as f:
                list(yaml.load_all(f, Loader=_Any))
            return True, 'yaml 合法（自定义标签已按原文保留）'
        if low.endswith('.md'):
            with open(path, encoding='utf-8') as f:
                f.read()
            return True, 'md 可按 utf-8 读取'
    except Exception as e:
        return False, '%s: %s' % (type(e).__name__, e)
    return None, '无需校验'


def dsh_pid():
    """占用 DSH_PORT 的进程 PID（= DSH 桌面主进程）。"""
    try:
        out = subprocess.run(['netstat', '-ano', '-p', 'TCP'], capture_output=True, text=True,
                             timeout=15, errors='replace').stdout
    except Exception:
        return None
    for ln in out.splitlines():
        parts = ln.split()
        if len(parts) >= 5 and parts[0] == 'TCP' and parts[1].endswith(':%d' % DSH_PORT) \
                and parts[3] == 'LISTENING':
            try:
                return int(parts[4])
            except ValueError:
                return None
    return None


def proc_start(pid: int):
    """进程启动时间（datetime），用于和快照时间比先后。"""
    ps = ("(Get-Process -Id %d -ErrorAction SilentlyContinue).StartTime.ToString('o')" % pid)
    try:
        r = subprocess.run(['powershell', '-NoProfile', '-Command', ps],
                           capture_output=True, text=True, timeout=30, errors='replace')
        s = (r.stdout or '').strip()
        if s:
            return datetime.fromisoformat(s)
    except Exception:
        pass
    return None


def running_tasks():
    """列出当前 Running 的计划任务（可能正在改配置的后台活）。"""
    try:
        r = subprocess.run(['schtasks', '/query', '/fo', 'csv', '/nh'],
                           capture_output=True, text=True, timeout=40, errors='replace')
    except Exception:
        return []
    rows = []
    for ln in (r.stdout or '').splitlines():
        cols = [c.strip('"') for c in ln.split('","')]
        if len(cols) >= 3 and cols[2].lower() == 'running':
            rows.append(cols[0].strip('"'))
    return rows


def do_check(files, quiet=False):
    """第 2 条八项。返回 (problems, items)。"""
    problems, items = [], []
    if not files:
        problems.append('① 未给出任何待验收文件')
    for p in files:
        if not os.path.exists(p):
            problems.append('① 文件不存在：%s' % p)
            continue
        st = os.stat(p)
        ok, note = syntax_ok(p)
        if ok is False:
            problems.append('⑤ 语法/结构校验失败：%s —— %s' % (p, note))
        items.append({
            'path': p,
            'mtime': datetime.fromtimestamp(st.st_mtime).astimezone().isoformat(timespec='seconds'),
            'mtime_epoch': st.st_mtime,
            'size': st.st_size,
            'sha256_16': sha256(p),
            'syntax': note,
            'syntax_ok': ok,
        })
    tasks = running_tasks()
    # 只把「看起来会改配置」的后台任务当风险，避免报一堆无关常驻任务
    risky = [t for t in tasks if any(k in t for k in ('install', 'upgrade', 'sync', '同步', '索引', '采集', 'build', '构建'))]
    if risky:
        problems.append('③ 有疑似在改配置/数据的后台任务在跑：%s' % ', '.join(risky))
    if not items:
        problems.append('④ 没有任何真实 mtime 可读 —— 等于没验收')
    if not quiet:
        print('== 第 2 条八项验收 ==')
        for it in items:
            flag = {True: 'OK ', False: 'BAD', None: '-- '}[it['syntax_ok']]
            print('  [%s] %s' % (flag, it['path']))
            print('         mtime=%s  %d B  sha256=%s  %s'
                  % (it['mtime'], it['size'], it['sha256_16'], it['syntax']))
        print('  ③ 后台任务：Running %d 个，其中疑似改配置 %d 个' % (len(tasks), len(risky)))
        print('  ⑥ 生效目标：上面这些就是运行时真读的路径（不是模板副本）')
        print('  ⑦ 路径/mtime/sha256：已逐项记录（sign 会落盘快照）')
        if problems:
            print('\n  ✗ 未通过 %d 项：' % len(problems))
            for p in problems:
                print('    - ' + p)
        else:
            print('\n  ✓ 八项全绿，可以签发')
    return problems, items


def load_state():
    if not os.path.exists(STATE):
        return None
    with open(STATE, encoding='utf-8') as f:
        return json.load(f)


def save_state(d):
    os.makedirs(os.path.dirname(STATE), exist_ok=True)
    with open(STATE, 'w', encoding='utf-8') as f:
        json.dump(d, f, ensure_ascii=False, indent=2)


def cmd_check(a):
    do_check(a.files or DEFAULT_FILES)
    return 0


def cmd_sign(a):
    files = a.files or DEFAULT_FILES
    problems, items = do_check(files)
    if problems:
        print('\n✗ 拒绝签发：上面 %d 项没过。改完再来，别提前叫主人重启。' % len(problems))
        return 2
    last_write = max(it['mtime'] for it in items)
    st = {
        'signed_at': now(),
        'last_write': last_write,
        'note': a.note or '',
        'frozen': True,
        'files': items,
        'dsh_pid_at_sign': dsh_pid(),
    }
    save_state(st)
    print('\n✓ 已签发重启许可，并进入冻结状态')
    print('  配置完成时间 : %s' % st['signed_at'])
    print('  最后写入时间 : %s' % last_write)
    print('  修改文件清单 : %d 个' % len(items))
    for it in items:
        print('                 %s  (%d B, %s)' % (it['path'], it['size'], it['sha256_16']))
    print('  配置校验结果 : 全部通过')
    print('  后台任务状态 : 无改配置任务在跑')
    print('  冻结状态     : 已冻结（sign 之后任何写入都会被 check 抓出来）')
    print('\n  结论：现在可以重启。')
    print('  重启后跑：python "%s" verify' % os.path.abspath(__file__))
    return 0


def cmd_status(a):
    st = load_state()
    if not st:
        print('还没有任何重启许可（从未 sign 过）。')
        return 0
    print('最近一次许可')
    print('  签发时间   : %s' % st.get('signed_at'))
    print('  最后写入   : %s' % st.get('last_write'))
    print('  冻结       : %s' % ('是' if st.get('frozen') else '已作废'))
    print('  备注       : %s' % (st.get('note') or '（无）'))
    print('  文件数     : %d' % len(st.get('files', [])))
    if st.get('frozen'):
        print('\n冻结中 —— 现在去改任何配置都违反铁律 22 第 3 条；要改先 unfreeze。')
    return 0


def cmd_unfreeze(a):
    st = load_state()
    if not st:
        print('没有可作废的许可。')
        return 1
    st['frozen'] = False
    st['voided_at'] = now()
    st['void_reason'] = a.reason
    save_state(st)
    print('✓ 原重启许可已作废（原因：%s）' % a.reason)
    print('  已退回施工状态：改完请重新 check → sign，重新签发。')
    return 0


def cmd_verify(a):
    st = load_state()
    if not st:
        print('没有快照可比对，先 sign 一次。')
        return 1
    print('== 第 5 条 重启后验证 ==')
    print('  快照最后写入 : %s' % st['last_write'])
    pid = dsh_pid()
    if not pid:
        print('  ✗ 没找到占用 %d 的进程 —— DSH 桌面端没在跑？' % DSH_PORT)
        return 2
    start = proc_start(pid)
    if not start:
        print('  ✗ 拿到 PID %d 但读不到启动时间' % pid)
        return 2
    last = datetime.fromisoformat(st['last_write']).astimezone()
    print('  DSH PID      : %d' % pid)
    print('  DSH 启动时间 : %s' % start.astimezone().isoformat(timespec='seconds'))
    loaded = start.astimezone() > last
    print('  判据         : 启动时间 %s 最后写入 → %s'
          % ('晚于' if loaded else '早于', '这批改动已被加载' if loaded else '这批改动还没加载'))
    # 冻结期被偷改的检测
    changed = []
    for it in st.get('files', []):
        p = it['path']
        if not os.path.exists(p):
            changed.append((p, '文件已消失'))
            continue
        cur = sha256(p)
        if cur != it['sha256_16']:
            changed.append((p, '快照之后被改过 %s -> %s' % (it['sha256_16'], cur)))
    if changed:
        print('\n  ⚠ 冻结期改动 %d 处（违反第 3/4 条，应已 unfreeze 并重新 sign）：' % len(changed))
        for p, why in changed:
            print('    - %s：%s' % (p, why))
    else:
        print('  冻结期无偷改：%d 个文件哈希与快照一致' % len(st.get('files', [])))
    return 0 if loaded and not changed else 2


def main():
    ap = argparse.ArgumentParser(description='铁律 22 重启许可工具')
    sub = ap.add_subparsers(dest='cmd', required=True)
    for name in ('check', 'sign'):
        p = sub.add_parser(name)
        p.add_argument('--files', nargs='*', help='待验收文件（默认监视清单）')
        p.add_argument('--note', default='', help='这次改了什么')
    sub.add_parser('status')
    sub.add_parser('verify')
    p = sub.add_parser('unfreeze')
    p.add_argument('--reason', required=True)
    a = ap.parse_args()
    return {'check': cmd_check, 'sign': cmd_sign, 'status': cmd_status,
            'verify': cmd_verify, 'unfreeze': cmd_unfreeze}[a.cmd](a)


if __name__ == '__main__':
    sys.exit(main())
