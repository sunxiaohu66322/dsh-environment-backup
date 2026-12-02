import http from 'node:http';
import fs from 'node:fs';

function probe(port, path) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const req = http.get({ host: '127.0.0.1', port, path, timeout: 15000 }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => resolve(`${port}${path} -> ${res.statusCode} ${Date.now() - t0}ms len=${d.length} head=${d.slice(0, 100).replace(/\s+/g, ' ')}`));
    });
    req.on('timeout', () => { req.destroy(); resolve(`${port}${path} -> TIMEOUT ${Date.now() - t0}ms`); });
    req.on('error', (e) => resolve(`${port}${path} -> ERR ${e.code}`));
  });
}

const out = [];
out.push(await probe(19200, '/api/ping'));
out.push(await probe(19200, '/api/state'));
out.push(await probe(18190, '/api/tasks?limit=5'));
out.push(await probe(18195, '/api/stats'));
out.push(await probe(20241, '/ready'));
fs.writeFileSync('G:\\Users\\Administrator\\Documents\\deepseek-harness\\default-workspace\\verify_ports.txt', out.join('\n'), 'utf8');
console.log(out.join('\n'));
