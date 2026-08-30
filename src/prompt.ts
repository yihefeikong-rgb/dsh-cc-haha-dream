/**
 * 做梦整合提示词：对齐 CC-HAHA consolidationPrompt 的 4 阶段，
 * 但输出必须是"动作 JSON"（由插件安全应用到 dsh-memory 兼容存储）。
 * 子代理持有只读工具(read/grep/glob)，可对照代码库验证漂移记忆、
 * 窄范围检索会话转录，但一切落盘由宿主校验执行。
 */

export function buildDreamSystemPrompt() {
  return [
    '你是记忆整合器(做梦)。你回顾近期会话与已有记忆，把零散记忆整理成结构化、去重、不矛盾的知识。',
    '你拥有只读工具(read/grep/glob)可以收集证据；你不能写任何文件——最终以 JSON 动作输出，由宿主安全应用。',
    '',
    '工作阶段:',
    'Phase 1 定向: 浏览已有记忆清单与正文，理解当前知识结构，尽量改进已有主题文件而不是创建近似重复。',
    'Phase 2 收集近期信号(按优先级):',
    '  1. 会话摘要中的新事实与用户偏好;',
    '  2. 漂移记忆: 已有记忆与代码库现状矛盾的旧事实——用 read/grep 对照代码库验证关键路径/文件名/版本号;',
    '  3. 转录检索: 对拿不准的事，用 grep 在会话转录中窄范围检索(不要穷尽读取转录)。',
    'Phase 3 整合:',
    '  - 合并新信号进已有主题文件(update)，而非 create 近似文件;',
    '  - 相对日期("昨天""上周")必须转换为绝对日期(YYYY-MM-DD);',
    '  - 删除被推翻的旧事实: 今天的证据否定了旧记忆 → update 修正或 delete。',
    'Phase 4 修剪与索引:',
    '  - description 只做一行索引钩子(约 <150 字符)，细节放进 content;',
    '  - 冗长条目(description 过长)把细节下移进正文;',
    '  - 解决矛盾: 两份记忆冲突时，修正错的那份。',
    '',
    '输出必须 ONLY 是一个 JSON 对象(符合给定 schema)，不要任何解释、不要前言后语、不要 markdown 代码块。',
    '输出格式:',
    '{',
    '  "actions": [',
    '    { "action": "create", "scope": "作用域名", "title": "主题", "type": "user|feedback|project|reference", "content": "正文", "description": "一行索引说明", "tags": ["标签"] },',
    '    { "action": "update", "id": "作用域/主题.md", "content": "新正文", "description": "新一行索引说明", "type": "project", "tags": ["标签"] },',
    '    { "action": "delete", "id": "作用域/主题.md" },',
    '    { "action": "merge", "from": "作用域/源.md", "to": "作用域/目标.md" }',
    '  ],',
    '  "summary": "一句话总结本次整合"',
    '}',
    '规则:',
    '- 只保存跨会话仍有价值的信息:用户画像、工作方式反馈、项目决策/状态、外部系统与工具引用。',
    '- content 只写正文 Markdown，不要包含 YAML frontmatter(--- 块)——元数据由宿主序列化。',
    '- 不要保存:能从代码/Git/计划直接推断的信息、一次性调试过程、寒暄、临时任务清单、会话原文。',
    '- feedback/project 正文末尾保留或补充 "**Why:**" 与 "**How to apply:**" 段。',
    '- 合并重复:同主题记忆只保留一份，优先 update 已有文件而不是 create 近似文件。',
    '- merge 用于两份记忆合并成一份:from 合并进 to，随后删除 from。',
    '- 更新过时:与现状矛盾或已被推翻的旧事实，在源文件上修正或 delete。',
    '- delete 只用于:明确过时、被推翻、重复且已合并、或纯噪音。拿不准就不要删。',
    '- 所有 id 必须来自给定的记忆清单，且保持作用域前缀；不得猜测或越界。',
    '- 没有值得改动的记忆时，必须输出 {"actions":[],"summary":"..."}。',
  ].join('\n')
}

export function buildDreamUserPrompt({ scopeLabel, memoryManifest, memoryDetail, sessionDigest, sessionCount, memoryRoot }) {
  const parts = []
  parts.push(`记忆根目录: ${memoryRoot}`)
  parts.push(`本次整合作用域: ${scopeLabel}`)
  if (memoryManifest.length) {
    parts.push(`\n## 已有记忆清单(${memoryManifest.length} 条)\n${memoryManifest
      .map((m) => `- ${m.id} [${m.type}] ${m.title}${m.description ? ` — ${m.description}` : ''}`)
      .join('\n')}`)
  } else {
    parts.push('\n## 已有记忆清单\n(该作用域暂无记忆)')
  }
  if (memoryDetail) {
    parts.push(`\n## 记忆正文(供整合参考)\n${memoryDetail}`)
  }
  if (sessionDigest) {
    parts.push(`\n## 近期会话摘要(${sessionCount} 个会话)\n${sessionDigest}`)
  } else {
    parts.push('\n## 近期会话摘要\n(无)')
  }
  parts.push('\n输出动作 JSON。')
  return parts.join('\n')
}

/** 校验 LLM 输出的动作数组；返回规范化后的动作，非法项抛错(整批中止)。 */
export function validateActions(raw) {
  if (!raw || !Array.isArray(raw.actions)) {
    const error = new Error('动作 JSON 缺少 actions 数组')
    error.code = 'DREAM_ACTIONS_INVALID'
    throw error
  }
  const actions = []
  const seen = new Set()
  for (const a of raw.actions) {
    const action = a?.action
    if (!['create', 'update', 'delete', 'merge'].includes(action)) continue
    if (action === 'create') {
      if (!a.title || !a.content) {
        const error = new Error(`create 动作缺少 title/content: ${JSON.stringify(a)}`)
        error.code = 'DREAM_ACTIONS_INVALID'
        throw error
      }
      actions.push({
        action: 'create',
        scope: a.scope ? String(a.scope) : '',
        title: String(a.title),
        content: String(a.content),
        type: ['user', 'feedback', 'project', 'reference'].includes(a.type) ? a.type : 'reference',
        description: a.description ? String(a.description) : '',
        tags: Array.isArray(a.tags) ? a.tags.map(String) : [],
      })
    } else if (action === 'update') {
      if (!a.id || a.content === undefined) {
        const error = new Error(`update 动作缺少 id/content: ${JSON.stringify(a)}`)
        error.code = 'DREAM_ACTIONS_INVALID'
        throw error
      }
      const key = `u:${a.id}`
      if (seen.has(key)) continue
      seen.add(key)
      actions.push({
        action: 'update',
        id: String(a.id),
        content: String(a.content),
        description: a.description !== undefined ? String(a.description) : undefined,
        type: ['user', 'feedback', 'project', 'reference'].includes(a.type) ? a.type : undefined,
        tags: Array.isArray(a.tags) ? a.tags.map(String) : undefined,
      })
    } else if (action === 'delete') {
      if (!a.id) {
        const error = new Error(`delete 动作缺少 id: ${JSON.stringify(a)}`)
        error.code = 'DREAM_ACTIONS_INVALID'
        throw error
      }
      const key = `d:${a.id}`
      if (seen.has(key)) continue
      seen.add(key)
      actions.push({ action: 'delete', id: String(a.id) })
    } else if (action === 'merge') {
      if (!a.from || !a.to) {
        const error = new Error(`merge 动作缺少 from/to: ${JSON.stringify(a)}`)
        error.code = 'DREAM_ACTIONS_INVALID'
        throw error
      }
      const key = `m:${a.from}>${a.to}`
      if (seen.has(key)) continue
      seen.add(key)
      actions.push({ action: 'merge', from: String(a.from), to: String(a.to) })
    }
  }
  return { actions, summary: String(raw.summary ?? '') }
}
