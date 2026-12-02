import fs from 'fs';
import net from 'net';

const vbs = 'G:\\Users\\Administrator\\Documents\\deepseek-harness\\default-workspace\\小浣熊自动签到\\dashboard\\start_dashboard.vbs';
const raw = fs.readFileSync(vbs, 'utf8');
const lines = raw.split(/\r?\n/);
const numbered = lines.map((l, i) => String(i + 1).padStart(3) + '| ' + l);

const out = [];
out.push('--- 行号 ---');
out.push(...numbered);
out.push('');
out.push('--- 19487 端口 ---');

const probe = await new Promise((resolve) => {
  const s = net.connect({ host: '127.0.0.1', port: 19487, timeout: 1500 });
  s.on('connect', () => { s.destroy(); resolve('OPEN'); });
  s.on('timeout', () => { s.destroy(); resolve('TIMEOUT'); });
  s.on('error', (e) => resolve('ERR ' + e.code));
});

out.push('19487 = ' + probe);

const dest = 'D:\\DSH_Cache\\cache\\tmp\\omb-a-isolated\\workspaces\\0e8c3de9-7028-4d95-994a-c233041ea53c\\vbs_report.txt';
fs.writeFileSync(dest, out.join('\n'), 'utf8');
