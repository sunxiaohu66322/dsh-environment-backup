// 终审重放：用宿主同款 loadProfileDirectory（dev 树 app-boot 副本）装 I: desktop profile
// installAnchor 与宿主 electron 一致 = apps/desktop/package.json
const boot = await import('file:///J:/SimonApp/AI-Workspace/deepseek-harness/apps/desktop/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js');
const r = boot.loadProfileDirectory('dsh', 'I:\\DSHHome\\profiles\\desktop', 'J:/SimonApp/AI-Workspace/deepseek-harness/apps/desktop/package.json');
const out = {
  layerCount: r.layers?.length,
  mine: r.layers?.filter((l) => String(l.packageName).includes('taskcenter')).map((l) => ({ packageName: l.packageName, patches: l.patches?.length })),
  skippedBundles: r.skippedBundles,
  userLayer: r.userLayerPatch !== undefined ? 'present' : 'absent',
};
console.log(JSON.stringify(out, null, 1));
