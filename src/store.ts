/**
 * dsh-dream 存储层：与 dsh-memory 完全兼容的记忆文件读写。
 * 文件格式、目录结构、索引格式与 dsh-memory 一致，两者可安全共存：
 *   ~/.dsh/memory/
 *   ├── MEMORY.md          索引(自动生成,按 项目 → 类型 分节)
 *   ├── .projects.json     项目作用域注册表(共享)
 *   ├── .dream-lock        做梦锁(mtime=上次整合时间)
 *   ├── .history/_index/   索引历史快照(最近 20 份,写索引前备份)
 *   ├── 通用/<title>.md
 *   └── <项目>/<title>.md   (frontmatter + Markdown)
 */
import { mkdir, readFile, writeFile, readdir, rename, unlink, stat } from 'node:fs/promises'
import { join, basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { homedir } from 'node:os'
import { GENERAL_SCOPE, isSafeScopeName, topScopeFromId } from './scope.ts'

export const MEMORY_TYPES = ['user', 'feedback', 'project', 'reference', 'archive']
export const INDEX_FILE = 'MEMORY.md'
export const LOCK_FILE = '.dream-lock'

/**
 * 索引渲染顺序(类型 → 小节标题)。必须与 dsh-memory 的 TYPE_ORDER 逐字一致：
 * 两个插件写同一份 ~/.dsh/memory/MEMORY.md，格式漂移会让对方的重建结果被覆盖。
 */
export const TYPE_ORDER = [
  ['user', '用户画像'],
  ['feedback', '反馈'],
  ['project', '项目状态'],
  ['reference', '工具参考'],
  ['archive', '归档'],
]

/** 索引快照目录(位于 .history 下，scan 会跳过 .history 整个子树)。 */
const INDEX_BACKUP_DIR = '_index'
const INDEX_BACKUP_KEEP = 20

export function defaultStorageDir() {
  return join(homedir(), '.dsh', 'memory')
}

export function parseFrontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text)
  if (!match) return { meta: {}, body: text }
  const meta = {}
  for (const line of match[1].split(/\r?\n/)) {
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    const key = line.slice(0, idx).trim()
    let value = line.slice(idx + 1).trim()
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1)
    if (value === 'null') value = null
    meta[key] = value
  }
  return { meta, body: text.slice(match[0].length) }
}

export function serializeMemory(memory) {
  const lines = ['---']
  if (memory.name) lines.push(`name: ${frontmatterLine(memory.name)}`)
  if (memory.description) lines.push(`description: ${frontmatterLine(memory.description)}`)
  if (memory.type) lines.push(`type: ${frontmatterLine(memory.type)}`)
  if (memory.created) lines.push(`created: ${frontmatterLine(memory.created)}`)
  if (memory.updated) lines.push(`updated: ${frontmatterLine(memory.updated)}`)
  if (Array.isArray(memory.tags) && memory.tags.length > 0) {
    lines.push(`tags: [${memory.tags.map((t) => `"${String(t).replaceAll('"', '\\"')}"`).join(', ')}]`)
  }
  if (memory.source) lines.push(`source: ${frontmatterLine(memory.source)}`)
  lines.push('---', '')
  const body = typeof memory.content === 'string' ? memory.content : ''
  return lines.join('\n') + body + (body.endsWith('\n') ? '' : '\n')
}

function frontmatterLine(value) {
  return String(value ?? '').replace(/\r?\n/g, ' ').trim()
}

/** title → 文件名(保留中文,清理非法字符,截断)。与 dsh-memory 一致。 */
export function slugify(title) {
  const cleaned = String(title ?? 'untitled')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 48)
  return cleaned || 'untitled'
}

export class MemoryStore {
  constructor(root, options = {}) {
    this.root = resolve(root)
    this.writeQueue = Promise.resolve()
    // 备份等 best-effort 路径的告警出口(插件注入 ctx.logger.warn)；未传则静默。
    this.onWarn = typeof options.onWarn === 'function' ? options.onWarn : null
  }

  pathOf(id) {
    const safeId = normalizeId(id)
    const abs = resolve(this.root, `${safeId}.md`)
    if (!isWithin(this.root, abs)) throw new Error('记忆路径越界')
    return abs
  }

  async ensureDirs() {
    const dirs = [this.root, join(this.root, '.history')]
    for (const d of dirs) await mkdir(d, { recursive: true })
  }

  /** 列出所有记忆文件(含子目录),返回 {id, absPath}。 */
  async scan(opts = {}) {
    const allowedScopes = normalizeScopes(opts.scopes)
    const found = []
    const walk = async (dir) => {
      let entries = []
      try {
        entries = await readdir(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const e of entries) {
        if (e.name === INDEX_FILE || e.name === '.history' || e.name === 'IMPORTED.md' || e.name === LOCK_FILE || e.name === REGISTRY) continue
        const abs = join(dir, e.name)
        if (e.isDirectory()) await walk(abs)
        else if (e.isFile() && e.name.endsWith('.md')) {
          const id = relative(this.root, abs).replace(/\.md$/i, '').split(sep).join('/')
          if (!allowedScopes || allowedScopes.has(topScopeFromId(id))) found.push({ id, abs })
        }
      }
    }
    await walk(this.root)
    return found
  }

  /** 读单条记忆(含 frontmatter 元数据)。 */
  async get(id, opts = {}) {
    const normalizedId = normalizeId(id)
    const files = await this.scan({ scopes: opts.scopes })
    const exact = files.find((f) => f.id === normalizedId)
    const matches = exact ? [exact] : files.filter((f) => f.id.endsWith(`/${normalizedId}`) || basename(f.abs, '.md') === normalizedId)
    if (matches.length !== 1) return null
    const abs = matches[0].abs
    let text
    try {
      text = await readFile(abs, 'utf8')
    } catch {
      return null
    }
    const { meta, body } = parseFrontmatter(text)
    return {
      id: matches[0].id,
      name: meta.name ?? basename(abs, '.md'),
      description: meta.description ?? '',
      type: meta.type ?? 'reference',
      tags: parseTags(meta.tags),
      created: meta.created ?? '',
      updated: meta.updated ?? '',
      source: meta.source ?? '',
      content: body.trim(),
      path: abs,
    }
  }

  /** 写入记忆。顶层目录=作用域。禁止静默覆盖。 */
  async write(input, opts = {}) {
    return this.withWriteLock(async () => {
      await this.ensureDirs()
      const type = MEMORY_TYPES.includes(input.type) ? input.type : 'reference'
      const scope = validateScope(opts.scope ?? GENERAL_SCOPE)
      const id = slugify(opts.id ?? input.title)
      const now = new Date().toISOString()
      const memory = {
        name: input.title,
        description: input.description ?? '',
        type,
        created: input.created ?? now,
        updated: now,
        tags: Array.isArray(input.tags) ? input.tags.filter(Boolean).map(String) : [],
        source: input.source ?? '',
        content: input.content ?? '',
      }
      const dir = resolve(this.root, scope)
      if (!isWithin(this.root, dir)) throw new Error('记忆作用域越界')
      await mkdir(dir, { recursive: true })
      const abs = resolve(dir, `${id}.md`)
      if (!isWithin(dir, abs)) throw new Error('记忆路径越界')
      const existing = await readFile(abs, 'utf8').catch(() => null)
      if (existing !== null && opts.overwrite !== true) {
        const error = new Error(`同名记忆已存在: ${scope}/${id}`)
        error.code = 'MEMORY_CONFLICT'
        throw error
      }
      await atomicWrite(abs, serializeMemory(memory))
      await this.refreshIndexUnlocked()
      const relId = relative(this.root, abs).replace(/\.md$/i, '').split(sep).join('/')
      return { id: relId, scope, path: abs, ...memory }
    })
  }

  /** 更新记忆：先存历史版本再覆盖。 */
  async update(id, patch) {
    return this.withWriteLock(async () => {
      const existing = await this.get(id, { scopes: patch.scopes })
      if (!existing) return null
      if (existing.content.trim() || existing.name) await this.saveHistory(existing.id, existing)
      const next = {
        ...existing,
        name: patch.title ?? existing.name,
        description: patch.description !== undefined ? patch.description : existing.description,
        type: patch.type !== undefined && MEMORY_TYPES.includes(patch.type) ? patch.type : existing.type,
        tags: patch.tags !== undefined ? patch.tags.filter(Boolean).map(String) : existing.tags,
        content: patch.content !== undefined ? patch.content : existing.content,
        updated: new Date().toISOString(),
      }
      await atomicWrite(existing.path, serializeMemory(next))
      await this.refreshIndexUnlocked()
      return { id: existing.id, ...next, path: existing.path }
    })
  }

  /** 删除记忆（先备份）。 */
  async remove(id, opts = {}) {
    return this.withWriteLock(async () => {
      const existing = await this.get(id, { scopes: opts.scopes })
      if (!existing) return false
      await this.saveHistory(existing.id, existing)
      await unlink(existing.path)
      await this.refreshIndexUnlocked()
      return true
    })
  }

  /** 保存历史版本到 .history/。 */
  async saveHistory(id, memory) {
    const ts = new Date().toISOString().replace(/[:.]/g, '-')
    const safeId = String(id).replace(/[\\/:*?"<>|]/g, '_')
    const abs = join(this.root, '.history', `${safeId}.${ts}.md`)
    const text = await readFile(memory.path, 'utf8').catch(() => serializeMemory(memory))
    await writeFile(abs, text, 'utf8')
  }

  /** 读索引文本。 */
  async readIndex() {
    try {
      return await readFile(join(this.root, INDEX_FILE), 'utf8')
    } catch {
      return ''
    }
  }

  /**
   * 重建 MEMORY.md 索引(按顶层项目文件夹分节,节内再按类型分组)。
   *
   * 输出必须与 dsh-memory 的 refreshIndexUnlocked 逐字节一致：两个插件写同一个
   * MEMORY.md，任何格式差异都会在每次写入时把对方的分组结构抹平(2026-09-14 修复：
   * 此前只写 `## <项目>` 不写 `### <类型>`，每次做梦都会清掉 dsh-memory 的类型小节)。
   * 因此这里不做写入侧截断(dsh-memory 也不截断；25KB/200 行上限只存在于
   * dsh-memory 的注入路径 recall.ts DEFAULT_INDEX_BYTES，用于读进上下文时裁剪)。
   */
  async refreshIndex() {
    return this.withWriteLock(() => this.refreshIndexUnlocked())
  }

  async refreshIndexUnlocked() {
    await this.ensureDirs()
    const files = await this.scan()
    const groups = new Map()
    for (const { id, abs } of files) {
      const text = await readFile(abs, 'utf8').catch(() => '')
      const { meta } = parseFrontmatter(text)
      const rel = relative(this.root, abs).split(sep).join('/')
      const topDir = rel.includes('/') ? rel.split('/')[0] : '(根)'
      const entry = {
        title: meta.name ?? basename(abs, '.md'),
        description: meta.description ?? '',
        type: meta.type ?? 'reference',
        updated: meta.updated ?? '',
        rel,
      }
      if (!groups.has(topDir)) groups.set(topDir, [])
      groups.get(topDir).push(entry)
    }
    const lines = ['# 记忆索引', '', `> 自动生成,共 ${files.length} 条记忆。`, '']
    const ordered = [...groups.keys()].sort((a, b) => (a === '通用' ? -1 : b === '通用' ? 1 : a.localeCompare(b, 'zh')))
    for (const dir of ordered) {
      const entries = groups.get(dir)
      if (!entries?.length) continue
      lines.push(`## ${dir}`, '')
      for (const [type, label] of TYPE_ORDER) {
        const typed = entries.filter((e) => (e.type ?? 'reference') === type)
        if (!typed.length) continue
        lines.push(`### ${label}`, '')
        for (const e of typed) {
          const hook = e.description ? ` — ${e.description}` : ''
          lines.push(`- [${e.title}](${e.rel})${hook}`)
        }
        lines.push('')
      }
    }
    await this.backupIndexUnlocked()
    await atomicWrite(join(this.root, INDEX_FILE), lines.join('\n'))
  }

  /**
   * 索引写入前的 best-effort 快照：把"将被覆盖的当前 MEMORY.md"存到
   * .history/_index/MEMORY.md.<ISO>.md。
   *
   * 为什么: 索引一直是原子覆盖，而 dsh-dream 与 dsh-memory 都会重写它 —— 写坏
   * (截断/格式漂移/半截内容)时没有任何回退点。与 saveHistory 同构：快照的是
   * 被改写前的版本，所以第一次备份就能留下"另一个插件写的那份好索引"。
   * 与最近一份快照内容相同则跳过(重复刷新不产生新文件)，只保留最近 20 份。
   * 全流程 try/catch：备份失败绝不阻断索引主流程，只通过 onWarn 告警。
   */
  async backupIndexUnlocked() {
    try {
      // 索引尚不存在(首次生成)时无可备份内容，属正常情况而非失败 → 不告警。
      const current = await readFile(join(this.root, INDEX_FILE), 'utf8').catch(() => '')
      if (!current) return
      const dir = join(this.root, '.history', INDEX_BACKUP_DIR)
      await mkdir(dir, { recursive: true })
      const previous = (await readdir(dir))
        .filter((name) => name.startsWith(`${INDEX_FILE}.`) && name.endsWith('.md'))
        .sort()
      const newest = previous.at(-1)
      if (newest) {
        const lastSnapshot = await readFile(join(dir, newest), 'utf8').catch(() => null)
        if (lastSnapshot === current) return
      }
      // ISO 时间戳:Windows 文件名不允许 ':'，与 saveHistory 同款替换。
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      await writeFile(join(dir, `${INDEX_FILE}.${stamp}.md`), current, 'utf8')
      const snapshots = (await readdir(dir))
        .filter((name) => name.startsWith(`${INDEX_FILE}.`) && name.endsWith('.md'))
        .sort()
      for (const stale of snapshots.slice(0, Math.max(0, snapshots.length - INDEX_BACKUP_KEEP))) {
        await unlink(join(dir, stale)).catch(() => {})
      }
    } catch (error) {
      this.onWarn?.(`[dsh-dream] 索引备份失败(已忽略): ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** 当前所有索引条目(结构化视图)。 */
  async indexEntries() {
    const text = await this.readIndex()
    const entries = []
    let section = '未分类'
    for (const line of text.split(/\r?\n/)) {
      if (line.startsWith('## ')) section = line.slice(3).trim()
      const m = /^- \[(.+?)\]\((.+?)\)(?: — (.*))?$/.exec(line)
      if (m) {
        entries.push({ title: m[1], rel: m[2], description: m[3] ?? '', section })
      }
    }
    return entries
  }

  /** 作用域清单(轻量索引条目,供 LLM 参考)。 */
  async manifest(scopes) {
    const files = await this.scan({ scopes })
    const entries = []
    for (const { id } of files) {
      const memory = await this.get(id, { scopes })
      if (!memory) continue
      entries.push({ id: memory.id, title: memory.name, description: memory.description, type: memory.type, tags: memory.tags, updated: memory.updated })
    }
    return entries
  }

  withWriteLock(operation) {
    const run = this.writeQueue.then(operation, operation)
    this.writeQueue = run.catch(() => {})
    return run
  }
}

export function parseTags(raw) {
  if (Array.isArray(raw)) return raw.map(String)
  if (raw === null || raw === undefined || raw === '') return []
  const value = String(raw)
  if (value.startsWith('[') && value.endsWith(']')) {
    return value
      .slice(1, -1)
      .split(',')
      .map((tag) => tag.trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1'))
      .filter(Boolean)
  }
  return [value]
}

function normalizeScopes(scopes) {
  if (!Array.isArray(scopes)) return null
  return new Set(scopes.map(validateScope))
}

function validateScope(scope) {
  if (!isSafeScopeName(scope)) throw new Error(`无效记忆作用域: ${scope}`)
  return scope
}

function normalizeId(id) {
  const value = String(id ?? '').replace(/\\/g, '/').replace(/\.md$/i, '')
  if (!value || value.startsWith('/') || value.split('/').some((part) => !part || part === '.' || part === '..')) {
    throw new Error('无效记忆 id')
  }
  return value
}

function isWithin(root, target) {
  const rel = relative(resolve(root), resolve(target))
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
}

async function atomicWrite(target, content) {
  await mkdir(dirname(target), { recursive: true })
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`
  await writeFile(temp, content, 'utf8')
  try {
    await rename(temp, target)
  } catch (error) {
    await unlink(temp).catch(() => {})
    throw error
  }
}

const REGISTRY = '.projects.json'
