/**
 * 做梦子代理：对齐 CC-HAHA runForkedAgent 的做法——
 * fork 一个子代理，继承会话模型配置(由 DSH 自行装配请求)，
 * 授予只读工具(read/grep/glob，对应原版 Read/Grep/Glob 无限制 +
 * 只读 Bash 的收集能力；原版的 Edit/Write 由宿主安全应用)，
 * 子代理按 outputSchema 输出整合动作 JSON，
 * 插件在 host 侧安全落盘。
 *
 * 用 ctx.subagents.start('spawn', ...) one-shot 运行并等待结果。
 * outputSchema 让 provider 强制校验结构化输出，避免模型输出散文。
 * 工具名不受支持(restrict 校验失败)时自动退回零工具纯推理模式。
 */
import { DreamError } from './errors.ts'
import { validateActions } from './prompt.ts'

/** 做梦子代理可用的只读工具名(host 落盘,子代理只收集证据)。 */
export const DEFAULT_READONLY_TOOLS = ['read', 'grep', 'glob']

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
 * 已注册的 LLM provider 名单(用于预检继承的模型路由是否可用)。
 */
function registeredProviders(ctx) {
  try {
    const list = ctx?.llm?.listProviders?.() ?? []
    return new Set(list.map((p) => p?.id).filter(Boolean))
  } catch { /* 忽略 */ }
  return new Set()
}

/**
 * 解析子代理的模型路由(provider/model)。
 *
 * 顺序: 1) 插件显式配置(cfg.provider/cfg.model) 2) 父会话实际模型选择
 *       (model/selection 事件——UI 选择存这里, 比 agent.options 准确:
 *       agent.options 可能是 agent 创建时的旧默认, 如官方 deepseek-official)
 *       3) 父 agent 的有效 options 4) 任一其他活跃 agent 的有效路由
 *       5) 已注册 adapter 的第一个 provider。
 * 无效路由(如父会话选了已下线的 provider)会直接让子代理 NO_ADAPTER 报错，
 * 这里预检后回退，保证做梦子代理总能拿到可用的模型。
 */
function resolveModelRoute(ctx, cfg, parent, agents) {
  const registered = registeredProviders(ctx)
  const valid = (provider) => Boolean(provider && registered.has(provider))
  if (cfg.provider && valid(cfg.provider)) {
    return { provider: cfg.provider, model: cfg.model || undefined }
  }
  // 父会话的实际模型选择(UI/会话级, 存于 model/selection 事件)
  try {
    const events = parent?.session?.snapshotEvents?.() ?? []
    for (const event of [...events].reverse()) {
      if (event?.type !== 'model/selection') continue
      const selected = event.data ?? {}
      if (selected.provider && valid(selected.provider)) {
        return { provider: selected.provider, model: selected.model || undefined }
      }
      break // 只认最新一次选择
    }
  } catch { /* 忽略 */ }
  if (parent?.options?.provider && valid(parent.options.provider)) {
    return { provider: parent.options.provider, model: parent.options.model || undefined }
  }
  for (const agent of agents ?? []) {
    if (agent?.options?.provider && valid(agent.options.provider)) {
      return { provider: agent.options.provider, model: agent.options.model || undefined }
    }
  }
  const first = (() => { try { return ctx?.llm?.listProviders?.()?.[0] } catch { /* 忽略 */ } })()
  if (first?.id) return { provider: first.id }
  return {}
}

/**
 * 从子代理会话事件中提取 turn 的真实失败原因
 * (in-process driver 只把 stopReason 扁平为 'error'，细节在 turn/end 事件里)。
 */
function extractTurnFailure(run) {
  try {
    const events = run?.localAgent?.session?.snapshotEvents?.() ?? []
    const end = [...events].reverse().find((e) => e?.type === 'turn/end')
    const reason = end?.data?.reason
    if (!reason) return ''
    const error = reason.error ?? reason.failure
    if (error?.message) return String(error.message)
    return JSON.stringify(reason).slice(0, 300)
  } catch { /* 忽略 */ }
  return ''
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

  // 继承会话模型；预检有效性，无效路由(如父会话选了已下线 provider)自动回退
  const agentOptions = {}
  const route = resolveModelRoute(ctx, cfg, parent, (() => { try { return ctx?.agents?.list?.() ?? [] } catch { /* 忽略 */ } return [] })())
  if (route.provider) agentOptions.provider = route.provider
  if (route.model) agentOptions.model = route.model
  if (Number(cfg.maxTokens) > 0) agentOptions.maxTokens = Number(cfg.maxTokens)

  try {
    const prompt = `${system}\n\n${userText}`
    const allowTools = Array.isArray(cfg.agentTools) && cfg.agentTools.length > 0 ? cfg.agentTools : DEFAULT_READONLY_TOOLS
    let run
    let toolDenied = false
    for (const providerName of ['spawn', 'fork']) {
      const startWith = (tools) => subagents.start(providerName, {
        label: 'dsh-dream',
        prompt: [{ type: 'text', text: prompt }],
        parent,
        signal: controller.signal,
        agentOptions,
        outputSchema: OUTPUT_SCHEMA,
        // 子代理只读收集(可对照代码库验证漂移记忆、窄检索转录);
        // 不暴露写工具——整合动作 JSON 由宿主校验后安全落盘。
        toolFilter: { allow: tools },
      })
      try {
        run = await startWith(allowTools)
        break
      } catch (error) {
        const message = String(error?.message ?? '')
        if (providerName === 'fork') throw error
        if (message.includes('no provider') || message.includes('not registered')) {
          continue // spawn 不存在时尝试 fork
        }
        if (!toolDenied && (message.includes('unknown global tool') || message.includes('restrict'))) {
          // 只读工具名不被本 DSH 支持 → 退回零工具纯推理
          toolDenied = true
          run = await startWith([])
          break
        }
        throw error
      }
    }
    if (!run) throw new DreamError('SUBAGENT_START_FAILED', '无法启动做梦子代理')

    const result = await run.result
    if (result.stopReason !== 'completed') {
      // 容错(2026-09-04): outputSchema 模式下模型若输出纯文本 JSON(未调用
      // structured_output 工具), driver 会把 stopReason 强制置为 "error"
      // (turn 本身已正常完成)。此时 output 若含合法动作 JSON 仍安全落盘;
      // 解析失败才按原样报错。
      if (result.structured === void 0) {
        const fallbackText = blocksToText(result.output)
        if (fallbackText.trim()) {
          try {
            return validateActions(parseJsonText(fallbackText))
          } catch {
            // 落到下方按原样报 SUBAGENT_FAILED
          }
        }
      }
      // 2026-09-12: in-process driver 只把 turn 失败扁平为 stopReason='error'，
      // 真实原因(如 NO_ADAPTER)在子代理会话的 turn/end 事件里——提取后透传。
      const turnFailure = extractTurnFailure(run)
      throw new DreamError(
        'SUBAGENT_FAILED',
        `做梦子代理结束(原因: ${result.stopReason})${result.diagnostic ? ` — ${result.diagnostic}` : ''}${turnFailure ? ` — ${turnFailure}` : ''}`,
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
