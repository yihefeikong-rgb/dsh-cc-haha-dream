/**
 * 近期会话收集：通过 DSH 的 `ctx.sessionQuery` 服务读取历史会话。
 *
 * 策略(有界、只读):
 *   - filterSessions 取"上次整合之后"的顶层会话(newest-first)
 *   - 跳过子代理会话(origin=subagent / delegationDepth>0)
 *   - listEvents 取每会话末尾 EVENT_WINDOW 条 seq → readEvent 一次拿全窗口正文
 *   - 只提炼 user/message 与 assistant/message 的文本，拼成有界摘要
 *
 * sessionQuery 服务不可用时返回 { available:false }，调用方降级(自动模式跳过)。
 */
export const DEFAULT_MAX_SESSIONS = 10
// readEvent 的 before 窗口有 readWindowMax(默认50) 上限，超过会抛错 → 必须 ≤50
export const DEFAULT_WINDOW_EVENTS = 50
const READ_WINDOW_MAX = 50
const MAX_EVENT_TEXT_CHARS = 4000

/** 从会话事件 data 中提取纯文本(与 dsh-memory events.ts 同逻辑)。 */
export function extractEventText(data) {
  const message = data?.message ?? data
  const content = message?.content
  if (typeof content === 'string') return content.trim()
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : part?.text ?? ''))
      .join('\n')
      .trim()
  }
  return String(message?.text ?? data?.text ?? '').trim()
}

export function sessionQuery(ctx) {
  const q = ctx?.sessionQuery
  if (!q || typeof q.filterSessions !== 'function') return null
  return q
}

function isTopLevel(record) {
  const header = record?.header ?? record
  return !header?.origin && !(Number(header?.delegationDepth ?? 0) > 0)
}

/**
 * 收集近期会话摘要。
 * @returns {Promise<{available:boolean, digest:string, count:number, sessionIds:string[], cwds:string[]}>}
 */
export async function collectRecentSessions(ctx, opts = {}) {
  const q = sessionQuery(ctx)
  if (!q) return { available: false, digest: '', count: 0, sessionIds: [], cwds: [] }

  const sinceMs = opts.sinceMs
  const maxSessions = Math.min(opts.maxSessions ?? DEFAULT_MAX_SESSIONS, 20)
  const maxDigestChars = Math.max(opts.maxDigestChars ?? 60000, 1000)
  const windowEvents = Math.max(opts.windowEvents ?? DEFAULT_WINDOW_EVENTS, 4)

  let records = []
  try {
    const filters = []
    if (sinceMs) filters.push({ kind: 'created-at', from: sinceMs })
    records = await q.filterSessions(filters, undefined)
  } catch (error) {
    return { available: true, digest: '', count: 0, sessionIds: [], cwds: [], error: String(error?.message ?? error) }
  }

  const top = records
    .filter(isTopLevel)
    .filter((record) => {
      const id = (record?.header ?? record)?.id
      return !opts.excludeSessionId || id !== opts.excludeSessionId
    })
    .slice(0, maxSessions)
  const sessionIds = []
  const cwds = []
  const chunks = []
  let digestLength = 0
  let count = 0

  for (const record of top) {
    if (digestLength >= maxDigestChars) break
    const header = record?.header ?? record
    const sessionId = header?.id
    if (!sessionId) continue
    const cwd = header?.cwd
    sessionIds.push(sessionId)
    if (cwd && !cwds.includes(cwd)) cwds.push(cwd)

    let text = ''
    try {
      text = await sessionTailText(q, sessionId, windowEvents, maxDigestChars - digestLength)
    } catch {
      text = ''
    }
    if (!text) continue
    count += 1
    const marker = `\n\n## 会话 ${header?.createdAt ? new Date(header.createdAt).toISOString().slice(0, 10) : ''} ${sessionId.slice(0, 8)}\n`
    const chunk = `${marker}${text}`
    chunks.push(chunk)
    digestLength += chunk.length
  }

  return { available: true, digest: chunks.join(''), count, sessionIds, cwds }
}

/** 取某会话末尾 windowEvents 条事件的可读文本(一次 readEvent)。 */
async function sessionTailText(q, sessionId, windowEvents, capChars) {
  let events = []
  try {
    events = await q.listEvents(sessionId)
  } catch {
    return ''
  }
  if (!Array.isArray(events) || events.length === 0) return ''
  const last = events[events.length - 1]
  const seq = last?.seq
  if (!Number.isInteger(seq)) return ''

  let window
  try {
    window = await q.readEvent({ sessionId, seq, before: Math.min(Math.max(windowEvents - 1, 0), READ_WINDOW_MAX) })
  } catch {
    return ''
  }
  const list = Array.isArray(window?.events) ? window.events : []
  const parts = []
  let length = 0
  for (const ev of list) {
    if (length >= capChars) break
    const type = ev?.type
    if (type !== 'user/message' && type !== 'assistant/message') continue
    const text = extractEventText(ev?.data)
    if (!text) continue
    const role = type === 'user/message' ? '用户' : '助手'
    const line = `${role}: ${text.slice(0, MAX_EVENT_TEXT_CHARS)}`
    parts.push(line)
    length += line.length
  }
  return parts.join('\n')
}
