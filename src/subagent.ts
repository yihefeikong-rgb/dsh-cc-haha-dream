/**
 * 做梦子代理：对齐 CC-HAHA runForkedAgent 的做法——
 * fork 一个子代理，继承会话模型配置(由 DSH 自行装配请求)，
 * 子代理按 outputSchema 输出整合动作 JSON，
 * 插件在 host 侧安全落盘。
 *
 * 用 ctx.subagents.start('spawn', ...) one-shot 运行并等待结果。
 * outputSchema 让 provider 强制校验结构化输出，避免模型输出散文。
 */
import { DreamError } from './errors.ts'
import { validateActions } from './prompt.ts'

/** 子代理输出 JSON Schema(仅用 type/properties/required/items/enum，符合 provider 子集)。 */
const OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    actions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['create', 'update', 'delete', 'merge'] },
          scope: { type: 'string' },
          title: { type: 'string' },
          id: { type: 'string' },
          from: { type: 'string' },
          to: { type: 'string' },
          content: { type: 'string' },
          description: { type: 'string' },
          type: { type: 'string', enum: ['user', 'feedback', 'project', 'reference'] },
          tags: { type: 'array', items: { type: 'string' } },
        },
        required: ['action'],
        additionalProperties: false,
      },
    },
    summary: { type: 'string' },
  },
  required: ['actions', 'summary'],
  additionalProperties: false,
}

/** 从子代理的最终输出块中提取纯文本。 */
function blocksToText(blocks) {
  if (!Array.isArray(blocks)) return ''
  return blocks
    .map((b) => (typeof b === 'string' ? b : b?.text ?? ''))
    .join('\n')
    .trim()
}

/** 兜底解析子代理文本输出中的 JSON 对象(提取第一个 { ... } 块)。 */
function parseJsonText(text) {
  const cleaned = String(text ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  try {
    return JSON.parse(cleaned)
  } catch (error) {
    const start = cleaned.indexOf('{')
    const end = cleaned.lastIndexOf('}')
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1))
      } catch {
        throw new DreamError('DREAM_JSON_INVALID', `做梦输出不是合法 JSON: ${error.message}`)
      }
    }
    throw new DreamError('DREAM_JSON_INVALID', `做梦输出不是合法 JSON: ${error.message}`)
  }
}

/**
 * 派生子代理执行一次整合推理。
 * @param {object} opts { system, userText, parent }
 * @returns {Promise<{actions: object[], summary: string}>} 校验后的动作清单与摘要
 */
export async function runDreamSubagent(ctx, cfg, { system, userText, parent }) {
  const subagents = ctx?.subagents
  if (!subagents || typeof subagents.start !== 'function') {
    throw new DreamError('SUBAGENT_UNAVAILABLE', '子代理服务不可用，无法执行做梦')
  }
  if (!parent) {
    throw new DreamError('AGENT_UNAVAILABLE', '没有可用的父会话 agent，无法派生子代理做梦')
  }

  const controller = new AbortController()
  const timeoutMs = Math.max(Number(cfg.agentTimeoutMs) > 0 ? Number(cfg.agentTimeoutMs) : 900000, 30000)
  const timeout = setTimeout(() => controller.abort(), timeoutMs)

  // 继承会话模型；未配置时用父 agent 的 provider/model（与 CC 继承 toolUseContext 同理）
  const agentOptions = {}
  const provider = cfg.provider || parent?.options?.provider
  const model = cfg.model || parent?.options?.model
  if (provider) agentOptions.provider = provider
  if (model) agentOptions.model = model
  if (Number(cfg.maxTokens) > 0) agentOptions.maxTokens = Number(cfg.maxTokens)

  try {
    const prompt = `${system}\n\n${userText}`
    let run
    for (const providerName of ['spawn', 'fork']) {
      try {
        run = await subagents.start(providerName, {
          label: 'dsh-dream',
          prompt: [{ type: 'text', text: prompt }],
          parent,
          signal: controller.signal,
          agentOptions,
          outputSchema: OUTPUT_SCHEMA,
          // 子代理只做推理输出，不暴露任何工具（防它乱改文件）
          toolFilter: { allow: [] },
        })
        break
      } catch (error) {
        if (providerName === 'fork') throw error
        if (String(error?.message ?? '').includes('no provider') || String(error?.message ?? '').includes('not registered')) {
          continue // spawn 不存在时尝试 fork
        }
        throw error
      }
    }
    if (!run) throw new DreamError('SUBAGENT_START_FAILED', '无法启动做梦子代理')

    const result = await run.result
    if (result.stopReason !== 'completed') {
      throw new DreamError(
        'SUBAGENT_FAILED',
        `做梦子代理结束(原因: ${result.stopReason})${result.diagnostic ? ` — ${result.diagnostic}` : ''}`,
      )
    }

    // 优先用 provider 校验过的结构化输出
    if (result.structured && typeof result.structured === 'object' && Array.isArray(result.structured.actions)) {
      return validateActions(result.structured)
    }

    // 兜底: 解析文本输出
    const text = blocksToText(result.output)
    if (!text.trim()) throw new DreamError('LLM_EMPTY_OUTPUT', '做梦子代理没有返回文本')
    return validateActions(parseJsonText(text))
  } finally {
    clearTimeout(timeout)
  }
}
