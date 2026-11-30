// 验证 dsh-router-laya 改造后「只切 effort、不动模型」。
// 直接 import 真实的 index.js，不复制实现。
const mod = await import('file:///I:/DSHHome/profiles/desktop/router-laya/index.js');

const { applyRoute, usableRoute, isOurRoute } = mod;

// 用户会话里的真实请求配置：模型是他自己选的 Flash Fast + 其它字段
const userRequest = {
  provider: 'command',
  model: 'deepseek/deepseek-v4.1-flash-fast',
  systemPrompt: 'x',
  maxTokens: 4096,
  messages: [],
};

const tiers = {
  low: { effort: 'off' },
  high: { effort: 'medium' },
  max: { effort: 'high' },
  critical: { effort: 'max' },
  fallback: { effort: 'medium' },
};

let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}  ${detail ?? ''}`); }
};

console.log('=== 1. applyRoute：只切 effort，模型必须原样保留 ===');
for (const [tier, route] of Object.entries(tiers)) {
  const out = applyRoute(userRequest, route);
  check(
    `${tier}: model 保持 ${userRequest.model}`,
    out.model === userRequest.model,
    `得到 ${out.model}`,
  );
  check(`${tier}: provider 保持 ${userRequest.provider}`, out.provider === userRequest.provider,
    `得到 ${out.provider}`);
  check(`${tier}: effort 被设为 ${route.effort}`, out.reasoningEffort === route.effort,
    `得到 ${out.reasoningEffort}`);
}

console.log('\n=== 2. 不污染原对象 ===');
const before = JSON.stringify(userRequest);
applyRoute(userRequest, tiers.max);
check('userRequest 未被就地修改', JSON.stringify(userRequest) === before);

console.log('\n=== 3. usableRoute：effort-only 路由不能被判为不可用 ===');
const fakeCtx = { get: (k) => (k === 'llm' ? { listProviders: () => [{ id: 'command' }] } : undefined) };
for (const [tier, route] of Object.entries(tiers)) {
  check(`${tier}: usableRoute 放行`, usableRoute(fakeCtx, route) === route);
}

console.log('\n=== 4. isOurRoute：自己写的 effort 必须被认出来（否则第二轮起就不再路由）===');
const served = { tier: 'high' };
const afterRoute = applyRoute(userRequest, tiers.high); // 这就是下一轮请求的样子
check('认出自己上一轮的写入', isOurRoute(afterRoute, served, tiers) === true);
check('别人的 effort（subagent 指定）不被认领',
  isOurRoute({ ...userRequest, reasoningEffort: 'xhigh' }, served, tiers) === false);

console.log('\n=== 5. 向后兼容：档位里若写了 provider/model，仍要覆盖 ===');
const explicit = { provider: 'ollama', model: 'hauhaucs-16k', effort: 'low' };
const legacy = applyRoute(userRequest, explicit);
check('显式 provider 生效', legacy.provider === 'ollama');
check('显式 model 生效', legacy.model === 'hauhaucs-16k');

console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
