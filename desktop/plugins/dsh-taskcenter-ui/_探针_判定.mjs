// 判定探针：resolveBundleDir 对 pruner 包解析到哪个目录、读到什么 manifest
const boot = await import('file:///J:/SimonApp/AI-Workspace/deepseek-harness/apps/desktop/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js');
const fs = await import('node:fs');
for (const name of ['@deepseek-ai/dsh-compaction-tool-result-pruner', '@deepseek-ai/dsh-compaction-image-offload', 'dsh-taskcenter-ui']) {
  let dir, manifest;
  try {
    dir = boot.resolveBundleDir('dsh', name, 'J:/SimonApp/AI-Workspace/deepseek-harness/apps/desktop/package.json', 'I:\\DSHHome\\profiles\\desktop');
    manifest = JSON.parse(fs.readFileSync(dir + '/package.json', 'utf8'));
    console.log(name, '\n  解析到:', dir, '\n  dsh.bundle:', JSON.stringify(manifest.dsh?.bundle));
  } catch (e) { console.log(name, '\n  解析失败:', String(e).slice(0, 120)); }
}
