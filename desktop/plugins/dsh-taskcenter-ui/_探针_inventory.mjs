// 查 dynamicCordisRunner/inventory 里的插件装载状态
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
const b64u = (b) => b.toString('base64').replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '');
const y = fs.readFileSync('I:\\DSHHome\\.credentials.yaml', 'utf8');
const sec = Buffer.from(y.match(/browser-session:[\s\S]*?secret:\s*['"]?([A-Za-z0-9_-]+)/)[1].replaceAll('-', '+').replaceAll('_', '/'), 'base64');
const au = '127.0.0.1:19387', name = 'dsh-auth-' + b64u(crypto.createHash('sha256').update(au).digest());
const i = Date.now(), body = b64u(Buffer.from(JSON.stringify({ version: 1, authority: au, issuedAt: i, expiresAt: i + 6 * 36e5 })));
const ck = name + '=v1.' + body + '.' + b64u(crypto.createHmac('sha256', sec).update(body).digest());
http.get('http://127.0.0.1:19387/api/dynamicCordisRunner/inventory', { headers: { cookie: ck } }, (r) => {
  const c = []; r.on('data', (x) => c.push(x));
  r.on('end', () => {
    const t = Buffer.concat(c).toString('utf8');
    console.log('status', r.statusCode, 'len', t.length);
    fs.writeFileSync('D:\\DSH_Cache\\cache\\tmp\\runner-inventory.json', t);
    const s = t, ix = s.indexOf('taskcenter');
    console.log('提到 taskcenter:', ix >= 0);
    if (ix >= 0) console.log('上下文:', s.slice(Math.max(0, ix - 400), ix + 400));
    else {
      try { const j = JSON.parse(t); console.log('结构键:', Object.keys(j)); console.log('样例:', JSON.stringify(j).slice(0, 800)); }
      catch { console.log('原文头:', s.slice(0, 800)); }
    }
  });
}).on('error', (e) => console.log('ERR', e.message));
