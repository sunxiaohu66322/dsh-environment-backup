"""把库里遗留的小写状态折成画布认识的规范值。

背景：早先后端只认 pending/in_progress/completed 六个小写词，画布认识 IDEA/ACTIVE/DONE…。
两套并存导致状态显示与筛选对不上。这里一次性统一，并把每次改动写进 events 留痕。

先 dry-run 看清单，加 --apply 才真改。
"""
import json
import sqlite3
import sys
import time

APPLY = '--apply' in sys.argv
CANON = {
    'pending': 'INBOX', 'in_progress': 'ACTIVE', 'completed': 'DONE',
    'paused': 'PAUSED', 'blocked': 'BLOCKED', 'cancelled': 'CANCELLED',
}
VALID = ('IDEA', 'INBOX', 'PLANNED', 'READY', 'ACTIVE', 'BLOCKED',
         'PAUSED', 'DONE', 'CANCELLED', 'ARCHIVED', 'AI_PENDING')

conn = sqlite3.connect('graph.db', timeout=10)
conn.row_factory = sqlite3.Row

rows = conn.execute("SELECT id, title, status FROM nodes WHERE is_deleted=0").fetchall()
todo, unknown = [], []
for r in rows:
    s = (r['status'] or '').strip()
    if s in VALID:
        continue
    if s.lower() in CANON:
        todo.append((r['id'], r['title'], s, CANON[s.lower()]))
    else:
        unknown.append((r['id'], r['title'], repr(s)))

print(f'共 {len(rows)} 个节点')
print(f'\n需要归一化：{len(todo)} 条')
for nid, title, old, new in todo:
    print(f'  {nid:<16} {old:<12} → {new:<10} {title[:40]}')
if unknown:
    print(f'\n认不出、需人工看：{len(unknown)} 条')
    for nid, title, s in unknown:
        print(f'  {nid:<16} status={s:<14} {title[:40]}')

if not APPLY:
    print('\n（dry-run，没写库。加 --apply 才真改）')
else:
    ts = time.strftime('%Y-%m-%dT%H:%M:%S')
    for nid, title, old, new in todo:
        conn.execute('UPDATE nodes SET status=?, updated_at=? WHERE id=?', (new, ts, nid))
        conn.execute(
            'INSERT INTO events (ts,node_id,actor,kind,from_val,to_val,payload) VALUES (?,?,?,?,?,?,?)',
            (ts, nid, 'human', 'status_migrated', old, new,
             json.dumps({'reason': '统一到画布状态词表'}, ensure_ascii=False)))
    conn.commit()
    print(f'\n已归一化 {len(todo)} 条，改动已写入 events')

left = conn.execute("SELECT COUNT(*) c FROM nodes WHERE is_deleted=0 AND status NOT IN "
                    "('IDEA','INBOX','PLANNED','READY','ACTIVE','BLOCKED','PAUSED',"
                    "'DONE','CANCELLED','ARCHIVED','AI_PENDING')").fetchone()['c']
print(f'剩余不合规状态：{left} 条')
conn.close()
