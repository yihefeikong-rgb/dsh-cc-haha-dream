/**
 * 做梦核心：一次整合 pass。
 *
 * 流程(对齐 CC-HAHA autoDream，执行部分改用 fork 子代理，避免裸 llm.stream
 * 与 provider 请求细节纠缠):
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
  return collectScopesFromCwds(root, activeCwds)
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
  const excludeSessionId = opts.excludeSessionId ?? undefined

  const scopes = await resolveDreamScopes(ctx, store, cfg, opts.scopes, { sinceMs })
  if (scopes.length === 0) return { status: 'no-scopes', summary: '', scopes: [], changed: 0, sessionsReviewed: 0 }

  // 收集近期会话摘要(一次;排除当前会话,对齐原版会话门)
  const recent = await collectRecentSessions(ctx, {
    sinceMs: force ? 0 : sinceMs,
    maxSessions: 10,
    maxDigestChars: cfg.maxDigestChars ?? 60000,
    excludeSessionId,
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
  const parent = findParentAgent(ctx, opts.preferredAgent)
  const { actions, summary } = await runDreamSubagent(ctx, cfg, { system, userText: user, parent })
  const changed = await applyActions(store, scopes, actions)

  return { status: 'done', summary, scopes, changed, sessionsReviewed, actions }
}

/**
 * 找一个活跃会话 agent 作为子代理的父(继承其模型配置)。
 * 优先用触发上下文(preferred，如 /dream 命令或 memory_dream 工具的会话)；
 * 否则从 agents 列表选第一个 provider 已注册(adapter 存在)的健康 agent，
 * 避免继承到选了无效 provider(如已下线模型)的会话导致 NO_ADAPTER。
 */
function findParentAgent(ctx, preferred) {
  try {
    const agents = ctx.agents?.list?.() ?? []
    if (preferred && agents.includes(preferred)) return preferred
    const registered = new Set(((() => { try { return ctx?.llm?.listProviders?.() ?? [] } catch { /* 忽略 */ } return [] })()).map((p) => p?.id).filter(Boolean))
    for (const agent of agents) {
      if (agent?.options?.provider && registered.has(agent.options.provider)) return agent
    }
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
  const prepared = await preflightActions(store, scopeSet, actions)
  let changed = 0
  for (const action of prepared) {
    switch (action.action) {
      case 'create': {
        if (action.existing) {
          await store.update(action.existing.id, {
            title: action.title,
            content: stripFrontmatter(action.content),
            type: action.type,
            tags: action.tags,
            description: action.description,
            scopes: [action.scope],
          })
        } else {
          await store.write({
            title: action.title,
            content: stripFrontmatter(action.content),
            type: action.type,
            tags: action.tags,
            description: action.description,
          }, { scope: action.scope })
        }
        changed += 1
        break
      }
      case 'update': {
        await store.update(action.existing.id, {
          title: action.title ?? action.existing.name,
          content: stripFrontmatter(action.content),
          type: action.type,
          tags: action.tags,
          description: action.description,
          scopes: [action.scope],
        })
        changed += 1
        break
      }
      case 'delete': {
        const removed = await store.remove(action.existing.id, { scopes: [action.scope] })
        if (removed) changed += 1
        break
      }
      case 'merge': {
        const addition = `\n\n---\n\n${action.fromMemory.content}`
        const alreadyMerged = action.toMemory.content.endsWith(addition)
        if (!alreadyMerged) {
          await store.update(action.toMemory.id, { content: `${action.toMemory.content}${addition}`, scopes: [action.toScope] })
        }
        await store.remove(action.fromMemory.id, { scopes: [action.fromScope] })
        changed += 1
        break
      }
    }
  }
  return changed
}

async function preflightActions(store, scopeSet, actions) {
  const prepared = []
  const claimed = new Map()
  const claim = (id, action) => {
    const normalized = normalizeActionId(id)
    const key = normalized.normalize('NFC').toLocaleLowerCase('en-US')
    if (claimed.has(key)) {
      throw new DreamError('DREAM_ACTION_CONFLICT', `同一批动作重复修改目标: ${normalized}`)
    }
    claimed.set(key, action)
  }
  const requireScope = (id, action) => {
    const scope = topScope(id)
    if (!scopeSet.has(scope)) throw new DreamError('DREAM_SCOPE_VIOLATION', `${action} 越界作用域: ${id}`)
    return scope
  }

  for (const action of actions) {
    switch (action.action) {
      case 'create': {
        const requestedScope = String(action.scope ?? '')
        const scope = requestedScope || GENERAL_SCOPE
        if (!scopeSet.has(scope)) throw new DreamError('DREAM_SCOPE_VIOLATION', `create 越界作用域: ${scope}`)
        const id = `${scope}/${slugify(action.title)}`
        claim(id, 'create')
        const existing = await store.get(id, { scopes: [scope] })
        if (existing && String(existing.name ?? '') !== String(action.title)) {
          throw new DreamError('DREAM_ACTION_CONFLICT', `标题不同但文件名截断冲突: ${existing.name} vs ${action.title}`)
        }
        prepared.push({ ...action, scope, existing })
        break
      }
      case 'update':
      case 'delete': {
        const id = normalizeActionId(action.id)
        const scope = requireScope(id, action.action)
        claim(id, action.action)
        const existing = await store.get(id, { scopes: [scope] })
        if (!existing) throw new DreamError('DREAM_TARGET_NOT_FOUND', `${action.action} 目标不存在: ${id}`)
        prepared.push({ ...action, id, scope, existing })
        break
      }
      case 'merge': {
        const from = normalizeActionId(action.from)
        const to = normalizeActionId(action.to)
        const fromScope = requireScope(from, 'merge')
        const toScope = requireScope(to, 'merge')
        if (from === to) throw new DreamError('DREAM_ACTION_CONFLICT', `merge 源和目标不能相同: ${from}`)
        claim(from, 'merge')
        claim(to, 'merge')
        const [fromMemory, toMemory] = await Promise.all([
          store.get(from, { scopes: [fromScope] }),
          store.get(to, { scopes: [toScope] }),
        ])
        if (!fromMemory || !toMemory) {
          throw new DreamError('DREAM_TARGET_NOT_FOUND', `merge 目标不存在: ${!fromMemory ? from : to}`)
        }
        prepared.push({ ...action, from, to, fromScope, toScope, fromMemory, toMemory })
        break
      }
      default:
        throw new DreamError('DREAM_ACTIONS_INVALID', `未知动作: ${action.action}`)
    }
  }
  return prepared
}

function topScope(id) {
  const normalized = String(id ?? '').replace(/\\/g, '/')
  return normalized.includes('/') ? normalized.split('/')[0] : ''
}

/** 剥离子代理输出中误带的 frontmatter 块(落盘时由 store 重新序列化)。 */
function stripFrontmatter(text) {
  const s = String(text ?? '')
  const m = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(s)
  return m ? s.slice(m[0].length) : s
}

function normalizeActionId(id) {
  return String(id ?? '').replace(/\\/g, '/').replace(/\.md$/i, '')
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
