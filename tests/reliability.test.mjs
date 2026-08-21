import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { applyActions, resolveDreamScopes } from '../src/dream.ts'
import { completeDreamLock, readLastDreamAt, tryAcquireDreamLock, rollbackDreamLock } from '../src/gates.ts'
import { MemoryStore, parseTags, serializeMemory } from '../src/store.ts'
import { GENERAL_SCOPE } from '../src/scope.ts'
import { runDreamSubagent } from '../src/subagent.ts'

async function fixture(fn) {
  const root = await mkdtemp(join(tmpdir(), 'dream-reliability-'))
  const store = new MemoryStore(root)
  try {
    await store.ensureDirs()
    return await fn({ root, store })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('auto/current 没有活跃项目时只返回通用作用域', async () => {
  await fixture(async ({ root, store }) => {
    await store.write({ title: '项目记忆', content: '不能被兜底选中' }, { scope: '其他项目' })
    const ctx = { agents: { list: () => [] } }
    assert.deepEqual(await resolveDreamScopes(ctx, store, { scopes: 'auto' }), [GENERAL_SCOPE])
    assert.deepEqual(await resolveDreamScopes(ctx, store, { scopes: 'current' }), [GENERAL_SCOPE])
  })
})

test('动作批次必须先完整校验，后续非法动作不能留下前序写入', async () => {
  await fixture(async ({ store }) => {
    await assert.rejects(
      applyActions(store, [GENERAL_SCOPE], [
        { action: 'create', scope: GENERAL_SCOPE, title: '不应落盘', content: 'x', type: 'reference', tags: [] },
        { action: 'update', id: `${GENERAL_SCOPE}/不存在`, content: 'y' },
      ]),
      (error) => error?.code === 'DREAM_TARGET_NOT_FOUND',
    )
    assert.equal((await store.manifest([GENERAL_SCOPE])).length, 0)
  })
})

test('create 显式越界作用域必须失败，不能静默写入通用', async () => {
  await fixture(async ({ store }) => {
    await assert.rejects(
      applyActions(store, [GENERAL_SCOPE], [
        { action: 'create', scope: '其他项目', title: '越界', content: 'x', type: 'reference', tags: [] },
      ]),
      (error) => error?.code === 'DREAM_SCOPE_VIOLATION',
    )
    assert.equal((await store.manifest([GENERAL_SCOPE])).length, 0)
  })
})

test('同一进程的 force 调用也不能抢占新鲜锁', async () => {
  await fixture(async ({ root }) => {
    const prior = await tryAcquireDreamLock(root)
    assert.equal(prior, 0)
    assert.equal(await tryAcquireDreamLock(root, true), null)
    await rollbackDreamLock(root, prior)
  })
})

test('并发获取锁时只能有一个调用成功', async () => {
  await fixture(async ({ root }) => {
    const results = await Promise.all([
      tryAcquireDreamLock(root, true),
      tryAcquireDreamLock(root, true),
    ])
    assert.equal(results.filter((value) => value !== null).length, 1)
    await rollbackDreamLock(root, results.find((value) => value !== null))
  })
})

test('失去 active token 的旧持有者不能回滚新成功时间戳', async () => {
  await fixture(async ({ root }) => {
    const prior = await tryAcquireDreamLock(root)
    assert.equal(prior, 0)
    await writeFile(join(root, '.dream-lock'), '')
    await writeFile(join(root, '.dream-lock.active'), 'new-owner-token')
    const successfulAt = await readLastDreamAt(root)
    await rollbackDreamLock(root, prior)
    assert.equal(await readLastDreamAt(root), successfulAt)
    assert.equal(await readFile(join(root, '.dream-lock.active'), 'utf8'), 'new-owner-token')
  })
})

test('失去 active token 后完成收尾会清本地所有权且不删除新锁', async () => {
  await fixture(async ({ root }) => {
    assert.equal(await tryAcquireDreamLock(root), 0)
    const activePath = join(root, '.dream-lock.active')
    await writeFile(activePath, 'new-owner-token')
    await completeDreamLock(root)
    assert.equal(await readFile(activePath, 'utf8'), 'new-owner-token')
    await unlink(activePath)
    const reacquired = await tryAcquireDreamLock(root)
    assert.equal(reacquired, 0)
    await rollbackDreamLock(root, reacquired)
  })
})

test('Windows 等价大小写目标在预检阶段整批拒绝', async () => {
  await fixture(async ({ store }) => {
    await assert.rejects(
      applyActions(store, [GENERAL_SCOPE], [
        { action: 'create', scope: GENERAL_SCOPE, title: 'Rule', content: 'A', type: 'reference', tags: [] },
        { action: 'create', scope: GENERAL_SCOPE, title: 'rule', content: 'B', type: 'reference', tags: [] },
      ]),
      (error) => error?.code === 'DREAM_ACTION_CONFLICT',
    )
    assert.equal((await store.manifest([GENERAL_SCOPE])).length, 0)
  })
})

test('merge 删除源失败后重试不会重复追加正文', async () => {
  await fixture(async ({ store }) => {
    const from = await store.write({ title: '来源', content: 'FROM' }, { scope: GENERAL_SCOPE })
    const to = await store.write({ title: '目标', content: 'TO' }, { scope: GENERAL_SCOPE })
    const remove = store.remove.bind(store)
    let failOnce = true
    store.remove = async (...args) => {
      if (failOnce) {
        failOnce = false
        throw new Error('模拟删除失败')
      }
      return remove(...args)
    }
    const actions = [{ action: 'merge', from: from.id, to: to.id }]
    await assert.rejects(applyActions(store, [GENERAL_SCOPE], actions), /模拟删除失败/)
    await applyActions(store, [GENERAL_SCOPE], actions)
    assert.equal((await store.get(to.id, { scopes: [GENERAL_SCOPE] })).content, 'TO\n\n---\n\nFROM')
    assert.equal(await store.get(from.id, { scopes: [GENERAL_SCOPE] }), null)
  })
})

test('磁盘 MEMORY.md 同时受 200 行和 25KB 上限约束并显示截断警告', async () => {
  await fixture(async ({ root, store }) => {
    const scopeDir = join(root, '很多记忆')
    await mkdir(scopeDir, { recursive: true })
    for (let index = 0; index < 220; index++) {
      const text = serializeMemory({
        name: `记忆 ${index}`,
        description: '很长的索引说明'.repeat(80),
        type: 'reference',
        content: `正文 ${index}`,
      })
      await writeFile(join(scopeDir, `记忆 ${index}.md`), text, 'utf8')
    }
    await store.refreshIndex()
    const index = await readFile(join(root, 'MEMORY.md'), 'utf8')
    assert.ok(index.split(/\r?\n/).length <= 200)
    assert.ok(Buffer.byteLength(index, 'utf8') <= 25 * 1024)
    assert.match(index, /WARNING：索引已截断/)
  })
})

test('标签解析与 dsh-memory 保持一致', () => {
  assert.deepEqual(parseTags('["alpha", \'beta\']'), ['alpha', 'beta'])
  assert.deepEqual(parseTags('单个 标签'), ['单个 标签'])
  assert.deepEqual(parseTags(null), [])
})

test('子代理只传宿主支持且启用的 maxTokens', async () => {
  let request
  const ctx = {
    subagents: {
      async start(_provider, value) {
        request = value
        return { result: Promise.resolve({ stopReason: 'completed', structured: { actions: [], summary: 'ok' } }) }
      },
    },
  }
  const parent = { options: { provider: 'parent-provider', model: 'parent-model' } }
  await runDreamSubagent(ctx, { maxTokens: 4096 }, { system: 'system', userText: 'user', parent })
  assert.deepEqual(request.agentOptions, { provider: 'parent-provider', model: 'parent-model', maxTokens: 4096 })

  await runDreamSubagent(ctx, { maxTokens: 0 }, { system: 'system', userText: 'user', parent })
  assert.deepEqual(request.agentOptions, { provider: 'parent-provider', model: 'parent-model' })
})
