// cookie 铸造探针：验证与 e2e 相同的铸码能否通过 19387 鉴权
import crypto from 'node:crypto';
import fs from 'node:fs';
const b64u = (b) => b.toString('base64').replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '');
const yaml = fs.readFileSync('I:\\DSHHome\\.credentials.yaml', 'utf8');
const m = yaml.match(/browser-session:[\s\S]*?secret:\s*['"]?([A-Za-z0-9_-]+)/);
if (!m) { console.log('secret 没匹配到'); process.exit(1); }
const secret = Buffer.from(m[1].replaceAll('-', '+').replaceAll('_', '/'), 'base64');
console.log('secret 字节数:', secret.length);
const authority = '127.0.0.1:19387';
const name = 'dsh-auth-' + b64u(crypto.createHash('sha256').update(authority).digest());
const issuedAt = Date.now();
const body = b64u(Buffer.from(JSON.stringify({ version: 1, authority, issuedAt, expiresAt: issuedAt + 6 * 3600e3 })));
const sig = b64u(crypto.createHmac('sha256', secret).update(body).digest());
const r = await fetch('http://127.0.0.1:19387/', { headers: { cookie: `${name}=v1.${body}.${sig}` }, redirect: 'manual' });
console.log('带 cookie 请求 / →', r.status);
const r2 = await fetch('http://127.0.0.1:19387/api/taskcenter/projects', { headers: { cookie: `${name}=v1.${body}.${sig}` } });
console.log('带 cookie 请求 /api/taskcenter/projects →', r2.status, (await r2.text()).slice(0, 120));
const r3 = await fetch('http://127.0.0.1:19387/api/task-board/state');
console.log('对照 task-board 裸连 →', r3.status);
