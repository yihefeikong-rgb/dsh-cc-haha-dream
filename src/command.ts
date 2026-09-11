/**
 * /dream 命令：手动立即触发一次记忆整合(做梦)。
 * 绕过时间/会话门控，但尊重锁(避免并发做梦)。
 */
import { executeDream } from './dream.ts'

export const DREAM_COMMAND = 'dream'

export function registerDreamCommand(ctx, store, cfg) {
  ctx.effect(() => ctx.commands.register({
    name: DREAM_COMMAND,
    description: '立即执行一次记忆整合(做梦)：回顾近期会话与记忆，合并重复、更新过时、修剪索引',
    input: { hint: '[all|current] — 作用域范围(可选，默认 auto)' },
    handler(invocation) {
      const raw = String(invocation.rawInput ?? '').trim()
      const scopes = raw === 'all' || raw === 'current' ? raw : undefined
      void (async () => {
        try {
          const result = await executeDream(ctx, store, cfg, { force: true, scopes, preferredAgent: invocation.agent })
          const statusText = {
            locked: '⚠️ 已有做梦在进行中，本次跳过',
            'no-scopes': '没有可整合的作用域',
            nothing: `✅ 做梦完成：${result.summary ?? '没有需要整合的内容'}`,
            done: `✅ 做梦完成：${result.summary ?? ''}（作用域 ${(result.scopes ?? []).join('、')}，变更 ${result.changed} 条，回顾 ${result.sessionsReviewed} 个会话）`,
          }[result.status] ?? `✅ 做梦完成（${result.status}）`
          invocation.agent.followup(createTextMessage(`[dsh-dream] ${statusText}`))
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          invocation.agent.followup(createTextMessage(`[dsh-dream] ❌ 做梦失败：${message}`))
        }
      })()
      return { kind: 'success', text: '🛌 做梦已在后台启动…' }
    },
  }))
}

function createTextMessage(text) {
  return {
    id: randomUUID(),
    role: 'user',
    source: { kind: 'dream-command' },
    content: [{ type: 'text', text }],
  }
}

function randomUUID() {
  try {
    return crypto.randomUUID()
  } catch {
    return `dream-${Date.now()}-${Math.random().toString(16).slice(2)}`
  }
}
