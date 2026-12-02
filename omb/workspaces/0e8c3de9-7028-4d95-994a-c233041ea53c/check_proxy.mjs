import { execFileSync } from 'child_process';
import net from 'net';

const out = [];

function reg(key) {
  try {
    const r = execFileSync('reg', ['query', key], { encoding: 'buffer' });
    return r.toString('utf8');
  } catch (e) {
    return 'ERR: ' + (e.status ?? '') + ' ' + (e.stdout ? e.stdout.toString('utf8') : '');
  }
}

const k = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
const txt = reg(k);
// reg output is GBK-ish; just pick ASCII lines
out.push('--- 代理设置 ---');
for (const line of txt.split(/\r?\n/)) {
  if (/ProxyEnable|ProxyServer|AutoConfigURL|ProxyOverride/i.test(line)) out.push(line.trim());
}

// who is on 19487
try {
  const ns = execFileSync('netstat', ['-ano'], { encoding: 'buffer' }).toString('utf8');
  const rows = ns.split(/\r?\n/).filter((l) => l.includes(':19487'));
  out.push('');
  out.push('--- 19487 监听 ---');
  out.push(...rows.map((r) => r.trim()));
  const pidMatch = rows.join(' ').match(/(\d+)\s*$/m);
  if (pidMatch) {
    const pid = pidMatch[1];
    out.push('');
    out.push('--- pid ' + pid + ' ---');
    try {
      const w = execFileSync('wmic', ['process', 'where', 'ProcessId=' + pid, 'get', 'ProcessId,CreationDate,CommandLine', '/format:list'], { encoding: 'buffer' }).toString('utf8');
      out.push(...w.split(/\r?\n/).filter((l) => l.trim()).map((l) => l.slice(0, 400)));
    } catch (e) {
      out.push('wmic failed');
    }
  }
} catch (e) {
  out.push('netstat failed');
}

const dest = 'D:\\DSH_Cache\\cache\\tmp\\omb-a-isolated\\workspaces\\0e8c3de9-7028-4d95-994a-c233041ea53c\\proxy_report.txt';
import fs from 'fs';
fs.writeFileSync(dest, out.join('\n'), 'utf8');
