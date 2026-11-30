// @local/dsh-master-rules
// 把 $DSH_HOME/MASTER.md（第 0 层级 · 主人铁律）作为**最靠前的 system-prompt 段**注入。
//
// 重建说明：2026-11-30 04:00 的缓存清理误删了原包体（连同 12 个插件、26 个技能），
// 本文件按 DSH 0.2.2-rc.3 的 `ctx.systemPrompt.section()` 公开 API 重写。
// 行为契约与原版一致：
//   - 每次装配时**重新读盘**（主人改了 MASTER.md 下一轮即生效）；
//   - order 取极小值，保证排在 persona / 工具策略 / 项目指令文件之前；
//   - 文件缺失或不可读时返回空串，绝不抛异常打断会话；
//   - 只读：不写、不改、不删 MASTER.md。

import { readFileSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';

export const name = 'master-rules';

// systemPrompt 服务必须就绪后才 apply
export const inject = ['systemPrompt'];

const DEFAULT_SECTION = 'master:level0-rules';
// 比任何内置段都靠前。DSH 内置 persona/工具策略为正数或零，这里取极负值。
const DEFAULT_ORDER = -100000;

function resolveHome() {
  return process.env.DSH_HOME
    || process.env.DSH_HOMEDIR
    || '';
}

function resolveFile(config) {
  if (config?.file && isAbsolute(config.file)) return config.file;
  const home = resolveHome();
  if (!home) return '';
  return join(home, config?.file || 'MASTER.md');
}

export function apply(ctx, config = {}) {
  const file = resolveFile(config);
  const sectionName = config.sectionName || DEFAULT_SECTION;
  const order = Number.isFinite(config.order) ? config.order : DEFAULT_ORDER;

  ctx.systemPrompt.section({
    name: sectionName,
    order,
    // 铁律正文里可能有 {{ }} 之类的字面量，禁止插值以免被当成变量吞掉
    interpolate: false,
    text: () => {
      if (!file) return '';
      try {
        const raw = readFileSync(file, 'utf8').trim();
        if (!raw) return '';
        // 明确标注来源与只读属性，避免模型把它当成可改写的草稿
        return [
          '<!-- 第 0 层级 · 主人铁律：以下内容来自主人人工维护的 MASTER.md，AI 只读，任何 AI 都不得修改。 -->',
          raw,
        ].join('\n\n');
      } catch {
        return '';
      }
    },
  });
}
