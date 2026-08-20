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
import { readLastDreamAt, SCAN_THROTTLE_MS } from './gates.ts'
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
  timeoutMs: z.natural().min(1000).default(180000).description('整合总超时(ms)'),
  agentTimeoutMs: z.natural().min(30000).default(900000).description('做梦子代理总超时(ms,默认15分钟)'),
  reasoningEffort: z.string().default('off').description('推理强度(子代理继承会话模型,此项一般用不到)'),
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
    timeoutMs: config.timeoutMs ?? 180000,
    agentTimeoutMs: config.agentTimeoutMs ?? 900000,
    reasoningEffort: config.reasoningEffort ?? 'off',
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
  const store = new MemoryStore(cfg.storageDir ?? defaultStorageDir())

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
 * 自动门控：开关→时间/内容量→节流→会话数；锁在 executeDream 内。
 * 触发模式(triggerMode):
 *   gates  : 仅 minHours + minSessions（原行为）
 *   volume : 仅按"近期待整合会话的内容量"估算触发（忽略 minHours，仍需 minSessions）
 *   hybrid : 时间或内容量先到先触发（默认）
 */
async function autoCheck(ctx, store, cfg, state) {
  try {
    const lastAt = await readLastDreamAt(store.root)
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

    const recent = await collectRecentSessions(ctx, {
      sinceMs: lastAt,
      maxSessions: 20,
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
    const result = await executeDream(ctx, store, cfg, { force: false, sinceMs: lastAt })
    ctx.logger?.info?.(`[dsh-dream] auto dream → ${result.status}${result.summary ? `: ${result.summary}` : ''}`)
  } catch (error) {
    ctx.logger?.warn?.(`[dsh-dream] auto check failed: ${error instanceof Error ? error.message : String(error)}`)
  }
}

export default { name, inject, Config, apply }
