/**
 * 做梦核心：一次整合 pass。
 *
 * 流程(对齐 CC-HAHA autoDream，执行部分改用 fork 子代理，避免裸 llm.stream
 * 与 provider 的 reasoningEffort/maxTokens 纠缠):
 *   1. 解析目标作用域(auto/all/current)
 *   2. 收集: 记忆清单+正文(有界) + 近期会话摘要(有界)
 *   3. fork 子代理(继承会话模型,DSH 自行装配请求)按 4 阶段提示词输出动作 JSON
 *   4. host 侧安全应用: create/update/delete/merge(原子写+历史备份)
 *   5. 重建 MEMORY.md 索引
 *
 * 锁由 executeDream 统一管理: 成功清 PID 正文(保留 mtime), 失败回滚。
 */
import { GENERAL_SCOPE, listScopes, resolveProjectScope } from './scope.ts'
import { slugify } from './store.ts'
import { collectRecentSessions, sessionQuery } from './sessions.ts'
import { buildDreamSystemPrompt, buildDreamUserPrompt } from './prompt.ts'
import { tryAcquireDreamLock, rollbackDreamLock, completeDreamLock } from './gates.ts'
import { runDreamSubagent } from './subagent.ts'
import { DreamError } from './errors.ts'

/** 解析本次做梦的目标作用域(数组)。override 优先，其次 cfg.scopes。 */
export async function resolveDreamScopes(ctx, store, cfg, override, opts = {}) {
  const root = store.root
  if (override === 'all' || cfg.scopes === 'all') return listScopes(root)

  const q = sessionQuery(ctx)
  const activeCwds = new Set()
  if (override === 'current' || cfg.scopes === 'current') {
    // 当前活跃会话 cwd
    try {
      for (const agent of ctx.agents?.list?.() ?? []) {
        const cwd = agent?.session?.header?.cwd
        if (cwd) activeCwds.add(cwd)
      }
    } catch { /* 忽略 */ }
    if (activeCwds.size === 0 && q) {
      try {
        const records = await q.filterSessions([], undefined)
        const cwd = records?.find((r) => r?.header?.cwd)?.header?.cwd
        if (cwd) activeCwds.add(cwd)
      } catch { /* 忽略 */ }
    }
    return collectScopesFromCwds(root, activeCwds)
  }

  // auto: 近期有活跃会话的项目(上次整合之后) + 通用
  if (q) {
    try {
      const recent = await collectRecentSessions(ctx, {
        sinceMs: opts.sinceMs,
        maxSessions: 8,
        maxDigestChars: 2000, // 只用于取 cwd，digest 本体在 pass 内重新收集
      })
      for (const cwd of recent.cwds) activeCwds.add(cwd)
    } catch { /* 忽略 */ }
    if (activeCwds.size === 0) {
      try {
        const records = await q.filterSessions([], undefined)
        for (const r of (records ?? []).slice(0, 8)) {
          if (r?.header?.cwd) activeCwds.add(r.header.cwd)
        }
      } catch { /* 忽略 */ }
    }
  }
  const scopes = collectScopesFromCwds(root, activeCwds)
  if (scopes.length <= 1) return listScopes(root) // 无活跃项目 → 全量
  return scopes
}

function collectScopesFromCwds(root, cwds) {
  const scopes = new Set([GENERAL_SCOPE])
  for (const cwd of cwds) {
    const scope = resolveProjectScope(root, cwd)
    if (scope) scopes.add(scope)
  }
  return [...scopes]
}

/**
 * 执行一次做梦整合。
 * @param {object} opts { force:boolean, scopes?:'auto'|'all'|'current', sinceMs?:number }
 * @returns {Promise<{status:string, summary:string, scopes:string[], changed:number, sessionsReviewed:number}>}
 */
export async function runDream(ctx, store, cfg, opts = {}) {
  const force = opts.force === true
  const root = store.root
  const sinceMs = opts.sinceMs ?? 0

  const scopes = await resolveDreamScopes(ctx, store, cfg, opts.scopes, { sinceMs })
  if (scopes.length === 0) return { status: 'no-scopes', summary: '', scopes: [], changed: 0, sessionsReviewed: 0 }

  // 收集近期会话摘要(一次)
  const recent = await collectRecentSessions(ctx, {
    sinceMs: force ? 0 : sinceMs,
    maxSessions: 10,
    maxDigestChars: cfg.maxDigestChars ?? 60000,
  })
  const sessionsReviewed = recent.available ? recent.count : 0
  const sessionDigest = recent.digest || ''

  // 收集记忆清单 + 正文(有界)
  const manifest = await store.manifest(scopes)
  const detail = await collectMemoryDetail(store, scopes, cfg.maxMemoryChars ?? 80000)

  if (manifest.length === 0 && !sessionDigest) {
    return { status: 'nothing', summary: '没有可整合的记忆或近期会话', scopes, changed: 0, sessionsReviewed }
  }

  const system = buildDreamSystemPrompt()
  const user = buildDreamUserPrompt({
    scopeLabel: scopes.join('、'),
    memoryManifest: manifest,
    memoryDetail: detail,
    sessionDigest,
    sessionCount: sessionsReviewed,
    memoryRoot: root,
  })

  // fork 子代理(继承会话模型)做整合推理 → 结构化动作(经 outputSchema 校验)
  const parent = findParentAgent(ctx)
  const { actions, summary } = await runDreamSubagent(ctx, cfg, { system, userText: user, parent })
  const changed = await applyActions(store, scopes, actions)

  return { status: 'done', summary, scopes, changed, sessionsReviewed, actions }
}

/** 找一个活跃会话 agent 作为子代理的父(继承其模型配置)。 */
function findParentAgent(ctx) {
  try {
    const agents = ctx.agents?.list?.() ?? []
    if (agents.length) return agents[0]
  } catch { /* 忽略 */ }
  return null
}

/** 读取目标作用域全部记忆正文，超过 maxChars 从末尾截断。 */
async function collectMemoryDetail(store, scopes, maxChars) {
  const files = await store.scan({ scopes })
  const parts = []
  let length = 0
  for (const { id, abs } of files) {
    const memory = await store.get(id, { scopes })
    if (!memory) continue
    const block = `\n--- ${id} [${memory.type}]${memory.description ? ` (${memory.description})` : ''}\n${memory.content}`
    if (length + block.length > maxChars) {
      parts.push(`\n...(超出 ${maxChars} 字符，其余记忆省略)...`)
      break
    }
    parts.push(block)
    length += block.length
  }
  return parts.join('')
}

/**
 * 安全应用动作。所有写操作经 store(原子写 + 历史备份 + 索引重建)，
 * 并校验 id 属于目标作用域，防止越界。
 * @returns {Promise<number>} 实际变更条数
 */
export async function applyActions(store, scopes, actions) {
  const scopeSet = new Set(scopes)
  let changed = 0
  for (const action of actions) {
    switch (action.action) {
      case 'create': {
        const scope = action.scope && scopeSet.has(action.scope) ? action.scope : GENERAL_SCOPE
        const existing = await store.get(`${scope}/${slugify(action.title)}`, { scopes: [scope] })
        if (existing) {
          await store.update(existing.id, {
            title: action.title,
            content: action.content,
            type: action.type,
            tags: action.tags,
            description: action.description,
            scopes: [scope],
          })
        } else {
          await store.write({
            title: action.title,
            content: action.content,
            type: action.type,
            tags: action.tags,
            description: action.description,
          }, { scope })
        }
        changed += 1
        break
      }
      case 'update': {
        const scope = topScope(action.id)
        if (!scopeSet.has(scope)) throw new DreamError('DREAM_SCOPE_VIOLATION', `update 越界作用域: ${action.id}`)
        const existing = await store.get(action.id, { scopes: [scope] })
        if (!existing) {
          // 目标不存在 → 以 id 的文件名作为标题新建(保留作用域)
          await store.write({
            title: basenameTitle(action.id),
            content: action.content,
            type: action.type ?? 'reference',
            tags: action.tags,
            description: action.description,
          }, { scope, id: action.id.split('/').pop() })
          changed += 1
          break
        }
        await store.update(existing.id, {
          title: action.title ?? existing.name,
          content: action.content,
          type: action.type,
          tags: action.tags,
          description: action.description,
          scopes: [scope],
        })
        changed += 1
        break
      }
      case 'delete': {
        const scope = topScope(action.id)
        if (!scopeSet.has(scope)) throw new DreamError('DREAM_SCOPE_VIOLATION', `delete 越界作用域: ${action.id}`)
        const removed = await store.remove(action.id, { scopes: [scope] })
        if (removed) changed += 1
        break
      }
      case 'merge': {
        const fromScope = topScope(action.from)
        const toScope = topScope(action.to)
        if (!scopeSet.has(fromScope) || !scopeSet.has(toScope)) {
          throw new DreamError('DREAM_SCOPE_VIOLATION', `merge 越界作用域: ${action.from} → ${action.to}`)
        }
        const from = await store.get(action.from, { scopes: [fromScope] })
        const to = await store.get(action.to, { scopes: [toScope] })
        if (from && to) {
          const merged = `${to.content}\n\n---\n\n${from.content}`
          await store.update(to.id, { content: merged, scopes: [toScope] })
          await store.remove(from.id, { scopes: [fromScope] })
          changed += 1
        }
        break
      }
      default:
        break
    }
  }
  return changed
}

function topScope(id) {
  const normalized = String(id ?? '').replace(/\\/g, '/')
  return normalized.includes('/') ? normalized.split('/')[0] : ''
}

function basenameTitle(id) {
  const parts = String(id ?? '').replace(/\\/g, '/').split('/')
  return parts[parts.length - 1] || 'untitled'
}

/**
 * 带锁的做梦入口：获取锁 → runDream → 失败回滚锁 mtime；成功清 PID 正文(保留 mtime)。
 * 手动触发(force)允许回收"自己进程"残留的自锁。
 * @returns {Promise<{status:string, summary?:string, scopes?:string[], changed?:number, sessionsReviewed?:number}>}
 */
export async function executeDream(ctx, store, cfg, opts = {}) {
  const root = store.root
  const allowSelf = opts.force === true
  const priorMtime = await tryAcquireDreamLock(root, allowSelf)
  if (priorMtime === null) {
    return { status: 'locked', summary: '已有做梦在进行中，本次跳过' }
  }
  try {
    const result = await runDream(ctx, store, cfg, opts)
    await completeDreamLock(root)
    return result
  } catch (error) {
    await rollbackDreamLock(root, priorMtime)
    throw error
  }
}
