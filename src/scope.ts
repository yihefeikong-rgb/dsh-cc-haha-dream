/**
 * 项目作用域解析：与 dsh-memory 完全兼容。
 * 读取同一 `.projects.json` 注册表，把 cwd → 稳定项目作用域。
 * 同一 Git 仓库的子目录共享作用域；无法解析时调用方只能使用通用记忆。
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync, mkdirSync } from 'node:fs'
import { basename, dirname, join, normalize, resolve } from 'node:path'
import { homedir } from 'node:os'

export const REGISTRY_FILE = '.projects.json'
export const GENERAL_SCOPE = '通用'

function canonicalPath(path) {
  try {
    return normalize(realpathSync(path)).replace(/[\\/]+$/, '').toLowerCase()
  } catch {
    return normalize(resolve(path)).replace(/[\\/]+$/, '').toLowerCase()
  }
}

function findProjectRoot(cwd) {
  let current = resolve(cwd)
  while (true) {
    if (existsSync(join(current, '.git'))) return current
    const parent = dirname(current)
    if (parent === current) return resolve(cwd)
    current = parent
  }
}

export function sanitizeScopeName(value) {
  let cleaned = String(value ?? '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 64)
  if (cleaned.startsWith('.')) cleaned = `dot-${cleaned.replace(/^\.+/, '') || 'project'}`
  return cleaned && cleaned !== '.' && cleaned !== '..' ? cleaned : 'project'
}

export function isSafeScopeName(value) {
  return typeof value === 'string'
    && value.length > 0
    && value === sanitizeScopeName(value)
    && !value.startsWith('.')
    && !value.includes('/')
    && !value.includes('\\')
}

function loadRegistry(memoryRoot) {
  try {
    const parsed = JSON.parse(readFileSync(join(memoryRoot, REGISTRY_FILE), 'utf8'))
    return parsed?.version === 1 && parsed.paths && typeof parsed.paths === 'object'
      ? parsed
      : { version: 1, paths: {} }
  } catch {
    return { version: 1, paths: {} }
  }
}

function saveRegistry(memoryRoot, registry) {
  mkdirSync(memoryRoot, { recursive: true })
  const target = join(memoryRoot, REGISTRY_FILE)
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(temp, JSON.stringify(registry, null, 2), 'utf8')
  renameSync(temp, target)
}

function existingScope(memoryRoot, name) {
  try {
    return readdirSync(memoryRoot, { withFileTypes: true })
      .find((entry) => entry.isDirectory() && entry.name.toLowerCase() === name.toLowerCase())
      ?.name
  } catch {
    return undefined
  }
}

/** 将 cwd 解析为稳定项目作用域（与 dsh-memory 的 resolveProjectScope 同逻辑）。 */
export function resolveProjectScope(memoryRoot, cwd) {
  if (typeof cwd !== 'string' || !cwd.trim()) return null
  const root = findProjectRoot(cwd.trim())
  const key = canonicalPath(root)
  const registry = loadRegistry(memoryRoot)
  const mapped = registry.paths[key]
  if (isSafeScopeName(mapped)) return mapped

  const base = sanitizeScopeName(basename(root))
  const usedByOtherPath = Object.entries(registry.paths)
    .some(([path, scope]) => path !== key && String(scope).toLowerCase() === base.toLowerCase())
  let scope = base
  const unownedExisting = existingScope(memoryRoot, base)
  if (scope === GENERAL_SCOPE || usedByOtherPath || unownedExisting) {
    const suffix = createHash('sha256').update(key).digest('hex').slice(0, 8)
    scope = `${base}-${suffix}`
  }
  registry.paths[key] = scope
  saveRegistry(memoryRoot, registry)
  return scope
}

export function scopesForCwd(memoryRoot, cwd) {
  const project = resolveProjectScope(memoryRoot, cwd)
  return project ? [GENERAL_SCOPE, project] : [GENERAL_SCOPE]
}

export function topScopeFromId(id) {
  const normalized = String(id ?? '').replace(/\\/g, '/')
  return normalized.includes('/') ? normalized.split('/')[0] : ''
}

/** 列出记忆根目录下的全部作用域目录（不含隐藏与系统文件）。 */
export function listScopes(memoryRoot) {
  try {
    return readdirSync(memoryRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory()
        && isSafeScopeName(entry.name)
        && entry.name !== '.history'
        && entry.name !== 'imported')
      .map((entry) => entry.name)
      .sort((a, b) => (a === GENERAL_SCOPE ? -1 : b === GENERAL_SCOPE ? 1 : a.localeCompare(b, 'zh')))
  } catch {
    return []
  }
}

/** Claude 会话目录默认位置（供导入/映射参考，未使用则忽略）。 */
export function claudeProjectsRoot() {
  return join(homedir(), '.claude', 'projects')
}
