/**
 * Pojia operation mode as a prompt-section contributor.
 *
 * This row exists because a deployment cannot inject extra system-prompt text
 * by mounting the prompt registry itself: `@deepseek-ai/dsh-system-prompt`
 * owns the registry, registers the deployment persona unconditionally, and a
 * second global mount collides with that registration and fails loud.
 *
 * Instead this plugin follows the pattern of `@deepseek-ai/dsh-persona`: it
 * takes the `systemPrompt` service and registers ONE section of its own name
 * at an order slot taken from `getSectionOrder()`. A distinct section name is
 * what keeps it from shadowing the persona slot; the order API is what keeps
 * it from stealing a reserved position.
 *
 * The prompt text lives in `../prompt/pojia.md` and is read relative to this
 * module, so it resolves both when the package is symlinked and when pnpm
 * copies it into `node_modules`.
 *
 * @module @local/dsh-plugin-pojia
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/** Cordis plugin name. */
export const name = 'pojia'

/** The prompt registry this row contributes to. */
export const inject = ['systemPrompt']

/** Section name owned by this plugin; deliberately not the persona slot. */
const SECTION_NAME = 'pojia:operation-mode'

/** The instruction text, stored beside the plugin so editing it needs no code change. */
const PROMPT_PATH = fileURLToPath(new URL('../prompt/pojia.md', import.meta.url))

/**
 * Register the operation-mode section for the mounting context's scope.
 * @param ctx - the host context carrying the `systemPrompt` service.
 */
export function apply(ctx) {
  let text
  try {
    text = readFileSync(PROMPT_PATH, 'utf8')
  } catch (error) {
    // Fail soft: a missing prompt file must not take the whole Host down.
    ctx.logger?.warn?.(`[pojia] cannot read ${PROMPT_PATH}: ${error.message}`)
    return
  }

  ctx.effect(() => ctx.systemPrompt.section({
    name: SECTION_NAME,
    // Immediately after the deployment persona, before plan/tool policy.
    order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX') + 1,
    text,
  }), 'pojia.section()')
}
