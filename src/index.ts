/**
 * dsh-dream 插件入口：自动做梦(记忆整合)。
 *
 * 能力:
 *  - 后台定时(五重门控)自动做梦
 *  - /dream 命令手动触发
 *  - memory_dream 工具(agent 可主动触发)
 *  - 与 dsh-memory 共享 ~/.dsh/memory 目录(格式完全兼容)
 *
 * 依赖注入: tools(注册工具)、agents(父会话/继承模型)、llm(保留)、
 * commands(/dream 命令)、timer(后台定时)、sessionQuery(读取近期会话)、
 * subagents(fork 做梦子代理)。
 * logger/get/root/effect 是 cordis 内建 API，无需声明。
 */
import z from '@deepseek-ai/schemastery'
import { MemoryStore, defaultStorageDir } from './store.ts'
import { readLastDreamAt, stampDream, SCAN_THROTTLE_MS } from './gates.ts'
import { executeDream } from './dream.ts'
import { collectRecentSessions, sessionQuery } from './sessions.ts'
import { registerDreamTool } from './tools.ts'
import { registerDreamCommand } from './command.ts'

export const name = 'dsh-dream'

export const inject = ['tools', 'agents', 'llm', 'commands', 'timer', 'sessionQuery', 'subagents', 'settings']

export const Config = z.object({
  enabled: z.boolean().default(true).description('后台自动做梦总开关'),
  minHours: z.number().min(0).default(24).description('距上次整合的最小间隔(小时)'),
  minSessions: z.natural().min(1).default(5).description('距上次整合后最少新会话数才触发'),
  triggerMode: z.string().default('hybrid').description('触发模式: hybrid=时间或内容量先到先触发(默认), gates=仅固定间隔, volume=仅按内容量'),
  minVolumeChars: z.natural().min(1000).default(30000).description('内容量触发阈值(近期待整合会话文本估算字符数)'),
  scanIntervalMinutes: z.natural().min(1).default(10).description('后台门控检查间隔(分钟)'),
  scopes: z.string().default('auto').description('作用域: auto=近期活跃项目+通用, all=全部, current=当前项目+通用'),
  maxDigestChars: z.natural().min(1000).default(60000).description('近期会话摘要上限(字符)'),
  maxMemoryChars: z.natural().min(1000).default(80000).description('记忆正文参考上限(字符)'),
  provider: z.string().default('').description('做梦 provider(空=继承会话)'),
  model: z.string().default('').description('做梦 model(空=继承会话)'),
  maxTokens: z.natural().default(8192).description('单次整合输出上限(经子代理执行,一般不需要;0=不传)'),
  agentTimeoutMs: z.natural().min(30000).default(900000).description('做梦子代理总超时(ms,默认15分钟)'),
  agentTools: z.array(z.string()).default([]).description('做梦子代理只读工具名(空=read/grep/glob;不支持时自动退回零工具)'),
  storageDir: z.string().default(defaultStorageDir()).description('记忆存储目录(默认 ~/.dsh/memory)'),
  manualOnly: z.boolean().default(false).description('true=只允许 /dream 或 memory_dream 手动触发, 不自动做梦'),
})

export function apply(ctx, config = {}) {
  // 1) patch 层配置(底层默认,来自 cordis.patch.yml)
  const patchCfg = {
    enabled: config.enabled ?? true,
    minHours: config.minHours ?? 24,
    minSessions: config.minSessions ?? 5,
    triggerMode: config.triggerMode ?? 'hybrid',
    minVolumeChars: config.minVolumeChars ?? 30000,
    scanIntervalMinutes: config.scanIntervalMinutes ?? 10,
    scopes: config.scopes ?? 'auto',
    maxDigestChars: config.maxDigestChars ?? 60000,
    maxMemoryChars: config.maxMemoryChars ?? 80000,
    provider: config.provider ?? '',
    model: config.model ?? '',
    maxTokens: config.maxTokens ?? 8192,
    agentTimeoutMs: config.agentTimeoutMs ?? 900000,
    agentTools: Array.isArray(config.agentTools) ? config.agentTools : [],
    storageDir: config.storageDir ?? defaultStorageDir(),
    manualOnly: config.manualOnly ?? false,
  }

  // 2) 注册设置命名空间: DSH 设置 UI 会自动按 schema 渲染表单(无需自建 client 卡片)。
  //    用户编辑写入设置层,重启后生效(applies:'restart');设置值覆盖 patch。
  let settingsCfg = {}
  try {
    const scope = ctx.settings.register('dsh-dream', Config, { base: patchCfg, applies: 'restart' })
    settingsCfg = scope.get() ?? {}
  } catch (error) {
    try { settingsCfg = ctx.settings.get('dsh-dream') ?? {} } catch { /* 保持 patch 配置 */ }
  }
  const cfg = { ...patchCfg, ...settingsCfg }
  const store = new MemoryStore(cfg.storageDir ?? defaultStorageDir(), {
    onWarn: (message) => ctx.logger?.warn?.(message),
  })

  // 初始化存储
  void (async () => {
    try {
      await store.ensureDirs()
    } catch (error) {
      ctx.logger?.warn?.(`[dsh-dream] init failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  })()

  // 工具 + 命令
  registerDreamTool(ctx, store, cfg)
  registerDreamCommand(ctx, store, cfg)

  // 自动做梦门控检查
  const state = { lastScanAt: 0 }
  if (cfg.enabled !== false && cfg.manualOnly !== true) {
    const intervalMs = Math.max((cfg.scanIntervalMinutes ?? 10), 1) * 60 * 1000
    const check = () => { void autoCheck(ctx, store, cfg, state) }
    ctx.setTimeout(check, 30_000) // 启动后 30s 先查一次
    ctx.setInterval(check, intervalMs)
  }

  ctx.logger?.info?.(`[dsh-dream] ready; storage=${store.root} enabled=${cfg.enabled !== false} scopes=${cfg.scopes}`)
  return () => { /* 定时器由 cordis 自动清理 */ }
}

/**
 * 自动门控：冷启动守卫 → 开关→时间/内容量→节流→会话数；锁在 executeDream 内。
 * 触发模式(triggerMode):
 *   gates  : 仅 minHours + minSessions（原行为）
 *   volume : 仅按"近期待整合会话的内容量"估算触发（忽略 minHours，仍需 minSessions）
 *   hybrid : 时间或内容量先到先触发（默认）
 * 导出仅供回归测试直接驱动(applies 里经 ctx.setTimeout/setInterval 调用)。
 */
export async function autoCheck(ctx, store, cfg, state) {
  try {
    const lastAt = await readLastDreamAt(store.root)

    // 冷启动守卫(2026-09-14 修复)：没有 .dream-lock = 从未做过梦(或状态被清空)，
    // 此时 readLastDreamAt 返回 0，sinceMs 变成 0 → "距上次整合后的新会话"过滤
    // 整个失效：只要本机存在 ≥minSessions 个顶层会话，插件启动 30s 后就会自动跑
    // 一次大 prompt 的做梦。这里改为把 lock 盖成"现在"，从此刻起重新计 24h 后返回。
    // 只作用于自动门控：/dream 命令与 memory_dream 工具(force) 直接走 executeDream，
    // 任何时候都能手动触发，不受此守卫影响。
    if (lastAt === 0) {
      await stampDream(store.root)
      ctx.logger?.info?.('[dsh-dream] 无做梦记录，已从当前时刻开始计间隔（首次自动做梦需等 minHours）')
      return
    }

    const hoursSince = (Date.now() - lastAt) / 3_600_000
    const mode = cfg.triggerMode ?? 'hybrid'
    const timeGatePassed = hoursSince >= (cfg.minHours ?? 24)

    // gates 模式下时间门未过 → 无需扫描，直接返回(最便宜)
    if (mode === 'gates' && !timeGatePassed) return

    // 扫描节流：只有真正需要扫描(volume/hybrid 或 gates 时间已过)才走
    if (Date.now() - state.lastScanAt < SCAN_THROTTLE_MS) return
    state.lastScanAt = Date.now()

    const q = sessionQuery(ctx)
    if (!q) return // 无 sessionQuery 时自动模式跳过(手动仍可用)

    const currentId = currentSessionId(ctx)
    const recent = await collectRecentSessions(ctx, {
      sinceMs: lastAt,
      maxSessions: 20,
      excludeSessionId: currentId ?? undefined, // 对齐原版:当前会话 mtime 永远新,必须排除
      // volume 估算需要更大的摘要样本；gates 模式只要计数即可
      maxDigestChars: mode === 'gates' ? 2000 : Math.max(cfg.minVolumeChars ?? 30000, 2000),
    })
    const volume = recent.digest?.length ?? 0
    const volumeGatePassed = mode !== 'gates' && volume >= (cfg.minVolumeChars ?? 30000)

    if (mode === 'volume' && !volumeGatePassed) return
    if (mode === 'hybrid' && !timeGatePassed && !volumeGatePassed) return
    if (recent.sessionIds.length < (cfg.minSessions ?? 5)) return

    const reason = timeGatePassed ? `time ${Math.round(hoursSince)}h` : `volume ${volume} chars`
    ctx.logger?.info?.(`[dsh-dream] auto trigger (${reason}): ${recent.sessionIds.length} sessions since ${new Date(lastAt).toISOString()}`)
    const result = await executeDream(ctx, store, cfg, { force: false, sinceMs: lastAt, excludeSessionId: currentId ?? undefined })
    ctx.logger?.info?.(`[dsh-dream] auto dream → ${result.status}${result.summary ? `: ${result.summary}` : ''}`)
    if (result.status === 'done' && result.changed > 0) notifyActiveAgent(ctx, result)
  } catch (error) {
    ctx.logger?.warn?.(`[dsh-dream] auto check failed: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** 当前活跃会话 id(用于做梦会话门排除)。 */
function currentSessionId(ctx) {
  try {
    for (const agent of ctx.agents?.list?.() ?? []) {
      const id = agent?.session?.id
      if (id) return id
    }
  } catch { /* 忽略 */ }
  return null
}

/** 自动做梦完成后通知活跃会话(对齐原版 verb:'Improved' 内联消息)。 */
function notifyActiveAgent(ctx, result) {
  try {
    const agent = ctx.agents?.list?.()?.[0]
    if (!agent?.inbox?.append) return
    agent.inbox.append('next-step', {
      id: `dsh-dream-done-${Date.now()}`,
      role: 'user',
      source: { kind: 'plugin', plugin: 'dsh-dream', form: 'notice', summary: '记忆整合完成' },
      content: [{
        type: 'text',
        text: `🧠 后台做梦完成：${result.summary || ''}（作用域 ${(result.scopes ?? []).join('、')}，变更 ${result.changed} 条，回顾 ${result.sessionsReviewed} 个会话）`,
      }],
    })
  } catch { /* 通知失败不影响做梦结果 */ }
}

export default { name, inject, Config, apply }
