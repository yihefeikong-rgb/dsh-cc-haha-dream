import { MemoryStore, parseFrontmatter, serializeMemory, slugify } from '../src/store.ts'
import { readLastDreamAt, tryAcquireDreamLock, rollbackDreamLock } from '../src/gates.ts'
import { extractEventText } from '../src/sessions.ts'
import { validateActions } from '../src/prompt.ts'
import { mkdtemp, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

let pass = 0, fail = 0
function assert(cond, msg) { if (cond) { pass++ } else { fail++; console.error('FAIL:', msg) } }

// --- store ---
const dir = await mkdtemp(join(tmpdir(), 'dream-test-'))
const store = new MemoryStore(dir)
await store.ensureDirs()
const w = await store.write({ title: '测试记忆', content: '这是一条测试内容', type: 'project', description: '测试', tags: ['a', 'b'] }, { scope: 'za xiang' })
assert(w.id === 'za xiang/测试记忆', `write id=${w.id}`)
const g = await store.get('za xiang/测试记忆', { scopes: ['za xiang'] })
assert(g && g.content === '这是一条测试内容', 'get content')
assert(g.tags.length === 2, 'tags parsed')
let conflict = false
try { await store.write({ title: '测试记忆', content: 'x' }, { scope: 'za xiang' }) } catch { conflict = true }
assert(conflict, 'same-name conflict')
await store.update('za xiang/测试记忆', { content: '更新后的内容', scopes: ['za xiang'] })
const g2 = await store.get('za xiang/测试记忆', { scopes: ['za xiang'] })
assert(g2.content === '更新后的内容', 'update content')
const hist = (await readdir(join(dir, '.history')).catch(() => [])).find((f) => f.startsWith('za xiang_测试记忆'))
assert(hist !== null, 'history backup exists')
const removed = await store.remove('za xiang/测试记忆', { scopes: ['za xiang'] })
assert(removed === true, 'remove ok')
const idx = await store.readIndex()
assert(idx.includes('# 记忆索引'), 'index header')

// --- gates ---
assert((await readLastDreamAt(dir)) === 0, 'lastDreamAt=0 initially')
const prior = await tryAcquireDreamLock(dir)
assert(prior === 0, 'acquire returns 0 prior')
assert((await readLastDreamAt(dir)) === 0, 'acquire does not stamp successful dream time')
assert((await tryAcquireDreamLock(dir)) === null, 'second acquire blocked (same pid live)')
await rollbackDreamLock(dir, 0)
assert((await readLastDreamAt(dir)) === 0, 'rollback to 0 removes lock')

// --- sessions ---
assert(extractEventText({ message: { content: 'hello' } }) === 'hello', 'extract string')
assert(extractEventText({ message: { content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] } }) === 'a\nb', 'extract array')
assert(extractEventText({ text: 'raw' }) === 'raw', 'extract raw')

// --- prompt ---
const ok = validateActions({ actions: [{ action: 'create', scope: 'za xiang', title: 'T', content: 'C' }, { action: 'update', id: 'za xiang/a.md', content: 'x' }, { action: 'delete', id: 'za xiang/b.md' }, { action: 'merge', from: 'za xiang/a.md', to: 'za xiang/b.md' }], summary: 's' })
assert(ok.actions.length === 4, 'validate 4 actions')
assert(ok.actions[0].type === 'reference', 'create default type')
let invalid = false
try { validateActions({ actions: [{ action: 'create', title: 'no content' }] }) } catch { invalid = true }
assert(invalid, 'invalid create rejected')
assert(validateActions({ actions: [], summary: '' }).actions.length === 0, 'empty ok')

console.log(`${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
