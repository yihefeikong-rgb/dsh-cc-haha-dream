/**
 * 做梦门控：对齐 CC-HAHA autoDream 的五重门控与锁文件机制。
 *
 * 锁文件 `.dream-lock` 位于记忆根目录：
 *   - 内容 = 持有者 PID
 *   - mtime = 上次整合时间(readLastDreamAt)
 *   - >1h 视为过期(防 PID 复用)可回收
 *   - 获取失败回滚 mtime(下次时间门控照常通过)
 */
import { mkdir, readFile, stat, unlink, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const LOCK_FILE = '.dream-lock'
export const HOLDER_STALE_MS = 60 * 60 * 1000
export const SCAN_THROTTLE_MS = 10 * 60 * 1000

export function lockPath(root) {
  return join(root, LOCK_FILE)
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
 * 获取锁：写入 PID，mtime=now。返回获取前的 mtime(用于回滚)，或 null=被占用/竞争失败。
 * @param {boolean} allowSelf 手动触发(force)时允许回收"自己进程"持有的自锁(成功后残留的自锁)。
 *                            auto 触发保持严格阻塞，避免堆积。
 */
export async function tryAcquireDreamLock(root, allowSelf = false) {
  const path = lockPath(root)
  let mtimeMs
  let holderPid
  try {
    const [s, raw] = await Promise.all([stat(path), readFile(path, 'utf8')])
    mtimeMs = s.mtimeMs
    const parsed = parseInt(raw.trim(), 10)
    holderPid = Number.isFinite(parsed) ? parsed : undefined
  } catch {
    // ENOENT — 无既有锁
  }
  if (mtimeMs !== undefined && Date.now() - mtimeMs < HOLDER_STALE_MS) {
    const selfHeld = holderPid === process.pid
    if (holderPid !== undefined && isProcessRunning(holderPid) && !(allowSelf && selfHeld)) {
      return null // 被其他活进程(或 auto 模式下的自锁)持有
    }
    // 死 PID、不可解析、或手动触发回收自锁 → 回收
  }
  await mkdir(root, { recursive: true })
  await writeFile(path, String(process.pid))
  let verify
  try {
    verify = await readFile(path, 'utf8')
  } catch {
    return null
  }
  if (parseInt(verify.trim(), 10) !== process.pid) return null // 竞争失败
  return mtimeMs ?? 0
}

/**
 * 成功完成后收尾：清空锁 PID 正文(保留文件与 mtime)。
 * mtime 仍是"上次整合时间"，供时间门控使用；但下一次获取不再被"本进程活 PID"误判为进行中。
 */
export async function completeDreamLock(root) {
  const path = lockPath(root)
  try {
    await writeFile(path, '')
  } catch {
    // best-effort
  }
}

/** 回滚锁：失败后恢复 mtime，清空 PID 正文。priorMtime 0 → 删除锁文件。 */
export async function rollbackDreamLock(root, priorMtime) {
  const path = lockPath(root)
  try {
    if (priorMtime === 0) {
      await unlink(path)
      return
    }
    await writeFile(path, '')
    const t = priorMtime / 1000
    await utimes(path, t, t)
  } catch {
    // 回滚失败只影响下次触发时间，不致命
  }
}

/** 手动 /dream 盖章：更新 mtime=now(仅当未持锁时)。 */
export async function stampDream(root) {
  try {
    await mkdir(root, { recursive: true })
    await writeFile(lockPath(root), String(process.pid))
  } catch {
    // best-effort
  }
}

function isProcessRunning(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  if (pid === process.pid) return true
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}
