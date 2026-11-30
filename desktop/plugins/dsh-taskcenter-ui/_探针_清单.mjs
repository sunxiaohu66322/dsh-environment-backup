// client 清单探针：查 dsh-taskcenter-ui 的 client.js 是否进了宿主装载清单
import crypto from 'node:crypto';
import fs from 'node:fs';
const b64u = (b) => b.toString('base64').replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '');
const yaml = fs.readFileSync('I:\\DSHHome\\.credentials.yaml', 'utf8');
const m = yaml.match(/browser-session:[\s\S]*?secret:\s*['"]?([A-Za-z0-9_-]+)/);
const secret = Buffer.from(m[1].replaceAll('-', '+').replaceAll('_', '/'), 'base64');
const authority = '127.0.0.1:19387';
const name = 'dsh-auth-' + b64u(crypto.createHash('sha256').update(authority).digest());
const issuedAt = Date.now();
const body = b64u(Buffer.from(JSON.stringify({ version: 1, authority, issuedAt, expiresAt: issuedAt + 6 * 3600e3 })));
const sig = b64u(crypto.createHmac('sha256', secret).update(body).digest());
const cookie = `${name}=v1.${body}.${sig}`;
// 1) 从首页 HTML 里挖清单 URL（?? 合成清单形如 /plugins/??hash1,hash2）
const home = await (await fetch('http://127.0.0.1:19387/', { headers: { cookie } })).text();
const mlist = home.match(/\/plugins\/\?\?[^"']+/);
console.log('清单URL:', mlist ? mlist[0].slice(0, 120) : '(首页没找到)');
if (mlist) {
  const list = await (await fetch('http://127.0.0.1:19387' + mlist[0], { headers: { cookie } })).text();
  console.log('含 taskcenter:', list.includes('dsh-taskcenter-ui'));
  console.log('命中片段:', JSON.stringify((list.match(/[^"]*taskcenter[^"]*/g) || []).slice(0, 8)));
  console.log('对照 purge:', list.includes('dsh-purge'), '/ session-shift:', list.includes('dsh-session-shift'));
}
