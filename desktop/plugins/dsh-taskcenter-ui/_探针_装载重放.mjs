// 终点判定：复现宿主装载管线，拿最终插件条目表
import { createRequire } from 'node:module';
const ANCHOR = 'J:\\SimonApp\\AI-Workspace\\deepseek-harness\\apps\\desktop\\.desktop-build\\development\\project\\package.json';
const require = createRequire(ANCHOR);
const bootPath = require.resolve('@deepseek-ai/dsh-app-boot');
const boot = await import(new URL('file:///' + bootPath.replaceAll('\\', '/')).href);

const r = boot.loadProfileDirectory('e2e', 'I:\\DSHHome\\profiles\\desktop', ANCHOR, {});
const allPatches = [...r.layers.flatMap((l) => l.patches), ...r.patches];
const warns = [];
console.log('app-boot 导出:', Object.keys(boot).filter((k) => /patch|entry|profile/i.test(k)).join(', '));
const applyFn = (await import('file:///J:/SimonApp/AI-Workspace/deepseek-harness/vendor/include/lib/index.js')).applyEntryPatches;
const data = applyFn([], structuredClone(allPatches), (m, ...a) => warns.push(String(m).replace(/%C/g, () => JSON.stringify(a.shift()))));
console.log('=== patch 阶段警告 ===');
warns.forEach((w) => console.log('  WARN:', w.slice(0, 200)));
console.log('=== 最终条目表（顶层 id 清单）===');
const ids = data.map((e) => e.id);
console.log('条目总数:', ids.length);
console.log('含 dsh-taskcenter-ui:', ids.includes('dsh-taskcenter-ui'));
console.log('前 40 个 id:', ids.slice(0, 40).join(', '));
const mine = data.find((e) => e.id === 'dsh-taskcenter-ui');
if (mine) console.log('我的行:', JSON.stringify(mine));
// 找同名/同 id 冲突
const dup = ids.filter((x, i) => ids.indexOf(x) !== i && x);
console.log('重复 id:', dup.length ? dup.join(',') : '无');
