/**
 * memory_dream 工具：agent 可主动触发一次记忆整合(做梦)。
 * 复用 dsh-memory 的工具注册模式(纯对象 + ctx.tools.register)。
 */
import { executeDream } from './dream.ts'

const STR = { type: 'string' }
const BOOL = { type: 'boolean' }

function renderText(title, text) {
  return [{ type: 'text', text: `${title}\n${String(text ?? '').slice(0, 12000)}` }]
}

export function registerDreamTool(ctx, store, cfg) {
  const tool = {
    name: 'memory_dream',
    description:
      '立即执行一次记忆整合(做梦)：回顾近期会话与已有记忆，合并重复、更新过时、删除矛盾、修剪重建索引。' +
      '适合在长时间工作后主动整理记忆。默认按插件配置的作用域范围执行。',
    parameters: {
      type: 'object',
      properties: {
        scopes: {
          ...STR,
          description: '作用域范围: auto=近期活跃项目+通用(默认), all=全部项目, current=当前项目+通用',
          enum: ['auto', 'all', 'current'],
        },
      },
      required: [],
    },
    output: { schema: { type: 'object' }, render: (_args, value) => renderText('memory_dream', typeof value === 'string' ? value : JSON.stringify(value, null, 2)) },
    async execute(args, exec) {
      // 优先用触发工具调用的会话作为子代理父会话(继承其模型路由)
      const preferredAgent = exec?.agent ?? exec?.session?.agent
      const result = await executeDream(ctx, store, cfg, { force: true, scopes: args?.scopes, preferredAgent })
      return result
    },
  }
  ctx.tools.register(tool)
  ctx.logger?.info?.('[dsh-dream] registered memory_dream tool')
}
