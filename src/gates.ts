/**
 * 做梦门控：对齐 CC-HAHA autoDream 的五重门控与锁文件机制。
 *
 * `.dream-lock` 的 mtime 记录上次整合时间；`.dream-lock.active` 通过
 * 独占创建保存本次唯一 token，负责跨进程互斥：
 *   - active 锁 >1h 视为过期并可回收
 *   - 只有成功完成且仍持有 token 的调用才更新时间戳
 */
import { mkdir, open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

export const LOCK_FILE = '.dream-lock'
export const ACTIVE_LOCK_FILE = '.dream-lock.active'
export const HOLDER_STALE_MS = 60 * 60 * 1000
export const SCAN_THROTTLE_MS = 10 * 60 * 1000
const ownedLocks = new Map()

export function lockPath(root) {
  return join(root, LOCK_FILE)
}

function activeLockPath(root) {
  return join(root, ACTIVE_LOCK_FILE)
}

/** mtime of lock file = 上次整合时间；文件不存在返回 0。每次检查一次 stat。 */
export async function readLastDreamAt(root) {
  try {
    const s = await stat(lockPath(root))
    return s.mtimeMs
  } catch {
    return 0
  }
}

/**
 * 获取锁：原子创建 active token。返回获取前的成功时间，或 null=被占用。
 * @param {boolean} _allowSelf 保留旧调用签名；新鲜活锁始终阻塞，包括同一进程。
 */
export async function tryAcquireDreamLock(root, _allowSelf = false) {
  const key = lockPath(root)
  if (ownedLocks.has(key)) return null
  const priorMtime = await readLastDreamAt(root)
  await mkdir(root, { recursive: true })
  const activePath = activeLockPath(root)
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = `${process.pid}:${randomUUID()}`
    try {
      const handle = await open(activePath, 'wx')
      try {
        await handle.writeFile(token, 'utf8')
      } catch (error) {
        await unlink(activePath).catch(() => {})
        throw error
      } finally {
        await handle.close()
      }
      ownedLocks.set(key, token)
      return priorMtime
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      const activeStat = await stat(activePath).catch(() => null)
      if (!activeStat) continue
      if (Date.now() - activeStat.mtimeMs < HOLDER_STALE_MS) return null

      const quarantine = `${activePath}.stale.${process.pid}.${randomUUID()}`
      try {
        await rename(activePath, quarantine)
        await unlink(quarantine).catch(() => {})
      } catch (renameError) {
        if (!['ENOENT', 'EEXIST'].includes(renameError?.code)) throw renameError
      }
    }
  }
  return null
}

/**
 * 成功完成后收尾：仍持有 active token 才更新时间戳，然后释放 active 锁。
 */
export async function completeDreamLock(root) {
  if (!await ownsActiveLock(root)) {
    await releaseOwnedLock(root)
    return
  }
  try {
    await writeFile(lockPath(root), '')
  } catch {
    // best-effort
  } finally {
    await releaseOwnedLock(root)
  }
}

/** 失败只释放调用者自己的 active 锁；成功时间戳从未被获取阶段修改。 */
export async function rollbackDreamLock(root, priorMtime) {
  void priorMtime
  await releaseOwnedLock(root)
}

/** 手动 /dream 盖章：更新 mtime=now(仅当未持锁时)。 */
export async function stampDream(root) {
  try {
    await mkdir(root, { recursive: true })
    await writeFile(lockPath(root), '')
  } catch {
    // best-effort
  }
}

async function releaseOwnedLock(root) {
  const key = lockPath(root)
  const token = ownedLocks.get(key)
  if (!token) return
  try {
    const path = activeLockPath(root)
    const current = await readFile(path, 'utf8').catch(() => '')
    if (current === token) await unlink(path).catch(() => {})
  } finally {
    ownedLocks.delete(key)
  }
}

async function ownsActiveLock(root) {
  const key = lockPath(root)
  const token = ownedLocks.get(key)
  if (!token) return false
  const current = await readFile(activeLockPath(root), 'utf8').catch(() => '')
  return current === token
}
