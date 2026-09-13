import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { applyActions, executeDream, resolveDreamScopes } from '../src/dream.ts'
import { completeDreamLock, readLastDreamAt, tryAcquireDreamLock, rollbackDreamLock } from '../src/gates.ts'
import { MemoryStore, parseTags, serializeMemory } from '../src/store.ts'
import { GENERAL_SCOPE } from '../src/scope.ts'
import { runDreamSubagent } from '../src/subagent.ts'
import { autoCheck } from '../src/index.ts'

async function fixture(fn) {
  const root = await mkdtemp(join(tmpdir(), 'dream-reliability-'))
  const store = new MemoryStore(root)
  try {
    await store.ensureDirs()
    return await fn({ root, store })
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 25 })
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

// --- 修复 1：索引重建必须与 dsh-memory 同格式(项目 → 类型分节,不做写入侧截断) ---

test('MEMORY.md 索引按 项目→类型 分节，输出与 dsh-memory 逐字节一致', async () => {
  await fixture(async ({ root, store }) => {
    await store.write({ title: '乙记忆', description: '乙说明', type: 'user', content: 'x' }, { scope: GENERAL_SCOPE })
    await store.write({ title: '甲记忆', description: '甲说明', type: 'project', content: 'x' }, { scope: GENERAL_SCOPE })
    await store.write({ title: '丁记忆', description: '丁说明', type: 'feedback', content: 'x' }, { scope: 'za xiang' })
    // 没有 type 字段的记忆 → 必须与 dsh-memory 一样优雅降级为 工具参考(reference)
    await writeFile(join(root, GENERAL_SCOPE, '丙记忆.md'), '---\nname: 丙记忆\n---\n\n正文\n', 'utf8')

    await store.refreshIndex()
    const index = await readFile(join(root, 'MEMORY.md'), 'utf8')
    const expected = [
      '# 记忆索引', '',
      '> 自动生成,共 4 条记忆。', '',
      `## ${GENERAL_SCOPE}`, '',
      '### 用户画像', '',
      '- [乙记忆](通用/乙记忆.md) — 乙说明', '',
      '### 项目状态', '',
      '- [甲记忆](通用/甲记忆.md) — 甲说明', '',
      '### 工具参考', '',
      '- [丙记忆](通用/丙记忆.md)', '',
      '## za xiang', '',
      '### 反馈', '',
      '- [丁记忆](za xiang/丁记忆.md) — 丁说明', '',
    ].join('\n')
    assert.equal(index, expected)
  })
})

test('索引不做写入侧截断：超过 200 行/25KB 仍全量写入并保留类型小节', async () => {
  await fixture(async ({ root, store }) => {
    const scopeDir = join(root, '很多记忆')
    await mkdir(scopeDir, { recursive: true })
    for (let index = 0; index < 220; index++) {
      const text = serializeMemory({
        name: `记忆 ${index}`,
        description: '很长的索引说明'.repeat(10),
        type: index % 2 ? 'project' : 'reference',
        content: `正文 ${index}`,
      })
      await writeFile(join(scopeDir, `记忆 ${index}.md`), text, 'utf8')
    }
    await store.refreshIndex()
    const index = await readFile(join(root, 'MEMORY.md'), 'utf8')
    assert.ok(index.split(/\r?\n/).length > 200, '超过 200 行不截断')
    assert.ok(Buffer.byteLength(index, 'utf8') > 25_000, '超过 25KB 不截断')
    assert.ok(!index.includes('WARNING'), '不再产生截断警告行')
    assert.match(index, /^### 项目状态$/m)
    assert.match(index, /^### 工具参考$/m)
    assert.equal(index.match(/^- \[记忆 /gm).length, 220, '220 条全部写入索引')
  })
})

// --- 修复 2：冷启动无 lock 守卫 ---

test('无 .dream-lock 时自动门控不会立刻做梦，而是盖上 lock 从当前时刻计时', async () => {
  await fixture(async ({ root, store }) => {
    assert.equal(await readLastDreamAt(root), 0)
    let queried = 0
    const ctx = {
      logger: { info() {}, warn() {} },
      sessionQuery: { filterSessions: async () => { queried += 1; return [] } },
      agents: { list: () => [] },
    }
    const cfg = { triggerMode: 'hybrid', minHours: 24, minSessions: 5, minVolumeChars: 30000 }

    await autoCheck(ctx, store, cfg, { lastScanAt: 0 })
    const stampedAt = await readLastDreamAt(root)
    assert.ok(stampedAt > 0, '无 lock 时已盖上 lock')
    assert.ok(Date.now() - stampedAt < 5000, 'lock mtime ≈ 现在')
    assert.equal(queried, 0, '守卫期间不扫描会话（不会触发做梦）')

    // 盖上 lock 之后仍走原有门控：gates 模式 + 时间未到 → 直接返回，不扫描
    await autoCheck(ctx, store, { ...cfg, triggerMode: 'gates' }, { lastScanAt: 0 })
    assert.equal(queried, 0)
    assert.ok(Date.now() - await readLastDreamAt(root) < 5000, 'lock 未被再次改写为更早时间')
  })
})

test('无 lock 时手动(force)做梦仍可立即执行，不受冷启动守卫影响', async () => {
  await fixture(async ({ root, store }) => {
    await store.write({ title: '有条目', content: 'x', type: 'reference' }, { scope: GENERAL_SCOPE })
    const ctx = {
      logger: { info() {}, warn() {} },
      agents: { list: () => [{ options: { provider: 'p', model: 'm' } }] },
      llm: { listProviders: () => [{ id: 'p' }] },
      subagents: {
        start: async () => ({ result: Promise.resolve({ stopReason: 'completed', structured: { actions: [], summary: 'ok' } }) }),
      },
    }
    assert.equal(await readLastDreamAt(root), 0)
    const result = await executeDream(ctx, store, { scopes: 'auto', maxDigestChars: 2000, maxMemoryChars: 2000, maxTokens: 0 }, { force: true })
    assert.equal(result.status, 'done')
    assert.ok(await readLastDreamAt(root) > 0)
  })
})

// --- 修复 3：索引备份 ---

test('索引原子写之前快照到 .history/_index，重复内容不重复备份，只保留最近 20 份', async () => {
  await fixture(async ({ root, store }) => {
    const indexDir = join(root, '.history', '_index')

    await store.write({ title: '第一条', content: 'x', type: 'reference' }, { scope: GENERAL_SCOPE })
    assert.deepEqual(await readdir(indexDir).catch(() => []), [], '首次生成索引时无可备份内容')

    await store.write({ title: '第二条', content: 'x', type: 'reference' }, { scope: GENERAL_SCOPE })
    const first = await readdir(indexDir)
    assert.equal(first.length, 1, '覆盖前留下快照')
    assert.match(first[0], /^MEMORY\.md\..+\.md$/)
    assert.ok((await readFile(join(indexDir, first[0]), 'utf8')).includes('第一条'), '快照内容 = 被覆盖前的那份索引')

    await store.refreshIndex()
    assert.equal((await readdir(indexDir)).length, 2)
    await store.refreshIndex() // 索引内容未变 → 与最近一份快照相同，不再产生新文件
    assert.equal((await readdir(indexDir)).length, 2)

    for (let index = 3; index <= 27; index++) {
      await store.write({ title: `第${index}条`, content: 'x', type: 'reference' }, { scope: GENERAL_SCOPE })
    }
    const kept = (await readdir(indexDir)).sort()
    assert.equal(kept.length, 20, '只保留最近 20 份')
    const counts = []
    for (const name of kept) {
      counts.push((await readFile(join(indexDir, name), 'utf8')).match(/^- \[/gm)?.length ?? 0)
    }
    assert.ok(counts[0] > 1, '最早的单条快照已被裁掉')
    assert.ok(counts.at(-1) > counts[0], '保留的是较新的快照')
  })
})

test('索引备份失败只告警，不影响索引写入主流程', async () => {
  await fixture(async ({ root }) => {
    const warnings = []
    const store = new MemoryStore(root, { onWarn: (message) => warnings.push(message) })
    await writeFile(join(root, '甲.md'), serializeMemory({ name: '甲', content: 'x' }), 'utf8')
    await store.refreshIndex() // 生成第一份索引
    await writeFile(join(root, '.history', '_index'), '占位文件，让 _index 目录无法创建', 'utf8')

    await writeFile(join(root, '乙.md'), serializeMemory({ name: '乙', content: 'y' }), 'utf8')
    await store.refreshIndex()

    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /索引备份失败/)
    const index = await store.readIndex()
    assert.ok(index.includes('甲') && index.includes('乙'), '索引仍然写入成功')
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
    // resolveModelRoute 只认「宿主已注册的 provider」(ctx.llm.listProviders)，
    // 缺这条 mock 时 provider 被判无效 → 路由为空，用例测不到目标路径。
    llm: { listProviders: () => [{ id: 'parent-provider' }] },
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
