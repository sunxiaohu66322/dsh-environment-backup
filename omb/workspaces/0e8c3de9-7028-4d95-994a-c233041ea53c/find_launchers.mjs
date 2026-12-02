import { execFileSync } from 'child_process';
import fs from 'fs';

const out = [];
const LINE = (s) => out.push(s);

function safe(label, fn) {
  try { fn(); } catch (e) { LINE(label + ' FAILED: ' + (e.status ?? e.message)); }
}

// 1) Startup folders
const startups = [
  'G:\\Users\\Administrator\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup',
  'F:\\Users\\Administrator\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup',
  'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\Startup',
];
LINE('=== 启动文件夹 ===');
for (const s of startups) {
  LINE('-- ' + s);
  safe('list', () => {
    if (!fs.existsSync(s)) { LINE('   (不存在)'); return; }
    for (const f of fs.readdirSync(s)) {
      const p = s + '\\' + f;
      let size = '';
      try { size = fs.statSync(p).isDirectory() ? 'DIR' : String(fs.statSync(p).size) + 'B'; } catch {}
      LINE('   ' + f + '  [' + size + ']');
    }
  });
}

// 2) Run keys
LINE('');
LINE('=== 注册表 Run ===');
const runKeys = [
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
  'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
  'HKLM\\Software\\Wow6432Node\\Microsoft\\Windows\\CurrentVersion\\Run',
];
for (const k of runKeys) {
  LINE('-- ' + k);
  safe('reg', () => {
    const buf = execFileSync('reg', ['query', k], { encoding: 'buffer' });
    const t = buf.toString('latin1');
    for (const line of t.split(/\r?\n/)) {
      if (line.trim() && !/^HKEY/i.test(line.trim())) LINE('   ' + line.trim().slice(0, 300));
    }
  });
}

// 3) scheduled tasks mentioning dashboard / 19487 / start_dashboard
LINE('');
LINE('=== 计划任务里提到 dashboard / 19487 的 ===');
safe('schtasks', () => {
  const buf = execFileSync('schtasks', ['/query', '/fo', 'csv', '/v'], { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 });
  const t = buf.toString('latin1');
  const lines = t.split(/\r?\n/);
  for (const line of lines) {
    if (/start_dashboard|19487|dashboard|小浣熊|raccoon/i.test(line)) {
      LINE('   ' + line.slice(0, 500));
    }
  }
});

fs.writeFileSync('D:\\DSH_Cache\\cache\\tmp\\omb-a-isolated\\workspaces\\0e8c3de9-7028-4d95-994a-c233041ea53c\\launchers.txt', out.join('\n'), 'utf8');
