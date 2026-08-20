/**
 * Smoke test for the dsh-dream browser half: materialize the ModuleLoader
 * bundle in Node with stubbed platform modules, run apply() against a mock
 * client context, and assert the settings card registration.
 *
 * Run: node --test tests/client.smoke.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const bundlePath = join(here, '..', 'lib', 'client.js')

/** Minimal jsx factory for materialization (components never render here). */
const jsx = (type, props, ...children) => ({ type, props, children })
const jsxs = (type, props) => ({ type, props })

/** React stub sufficient to materialize the factory (no render happens). */
const reactStub = {
  useState: () => [undefined, () => {}],
  useId: () => 'id',
  useSyncExternalStore: () => undefined,
  Fragment: Symbol('Fragment'),
}
const jsxRuntimeStub = { jsx, jsxs }

function materialize() {
  const code = readFileSync(bundlePath, 'utf8')
  let registration
  const window = {
    __ModuleLoader__: {
      load(reg) { registration = reg },
    },
  }
  const require = (spec) => {
    if (spec === 'react') return reactStub
    if (spec === 'react/jsx-runtime') return jsxRuntimeStub
    throw new Error(`unexpected require: ${spec}`)
  }
  const fn = new Function('window', 'require', code)
  fn(window, require)
  assert.ok(registration, 'bundle must register with window.__ModuleLoader__')
  assert.equal(registration.id, 'dsh-dream')
  const mod = registration.factory(require)
  return mod
}

function mockCtx() {
  const effects = []
  const localeDicts = {}
  const slotInjections = {}
  const captured = { opts: undefined }
  const ctx = {
    effect(fn, label) { const disposer = fn(); effects.push({ fn, label, disposer }); return disposer },
    locale: {
      register(ns, dicts) { localeDicts[ns] = dicts },
      bind() { return (key) => key },
    },
    settingsScope: {
      bind({ namespace }) {
        return {
          namespace,
          subscribe() { return () => {} },
          getSnapshot() {
            return { status: 'ready', value: {}, base: {}, user: {}, revision: 0, writable: true }
          },
          set() { return Promise.resolve() },
          unset() { return Promise.resolve() },
        }
      },
    },
    slots: {
      register(opts) { captured.opts = opts; return () => {} },
      inject(name, fn) { slotInjections[name] = fn },
    },
  }
  return { ctx, effects, localeDicts, slotInjections, captured }
}

test('bundle materializes and exposes apply/inject', () => {
  const mod = materialize()
  assert.equal(typeof mod.apply, 'function')
  assert.ok(Array.isArray(mod.inject))
  assert.deepEqual(mod.inject, ['slots', 'locale', 'settingsScope'])
})

test('apply registers dictionaries and the plugin.item card', () => {
  const { ctx, localeDicts, slotInjections, captured } = mockCtx()
  const mod = materialize()
  mod.apply(ctx)
  // dictionaries
  assert.ok(localeDicts['dsh-dream'], 'zh/en dictionaries registered under dsh-dream')
  assert.ok(localeDicts['dsh-dream'].zh['card.title'])
  assert.ok(localeDicts['dsh-dream'].en['card.title'])
  // one settings.plugin.item registration
  assert.equal(typeof slotInjections['settings.plugin.item'], 'function')
  const disposer = slotInjections['settings.plugin.item']()
  assert.equal(typeof disposer, 'function')
  assert.equal(captured.opts.name, 'settings.plugin.item')
  assert.equal(captured.opts.key, 'dsh-dream')
  assert.equal(captured.opts.order, 40)
  assert.equal(captured.opts.locale, 'dsh-dream')
  assert.equal(typeof captured.opts.inject, 'function')
  const face = captured.opts.inject()
  assert.equal(typeof face.t, 'function')
  assert.ok(face.scope)
  assert.equal(face.scope.namespace, 'dsh-dream')
})

test('css tag id is unique and declared', () => {
  const code = readFileSync(bundlePath, 'utf8')
  assert.ok(code.includes('data-plugin-css='), 'injects a style tag with data-plugin-css')
  assert.ok(code.includes('"dsh-dream/DreamSettingsCard.css"'), 'declares the css tag id')
})

test('plannedWrite resolves drafts to safe writes', () => {
  const mod = materialize()
  const { plannedWrite } = mod
  const text = { key: 'provider', kind: 'text' }
  const num = { key: 'minHours', kind: 'number' }
  const bool = { key: 'enabled', kind: 'toggle' }
  const select = { key: 'triggerMode', kind: 'select' }
  // clear
  assert.deepEqual(plannedWrite(text, { kind: 'clear' }), { op: 'unset' })
  // text: non-empty → set; blank → unset
  assert.deepEqual(plannedWrite(text, { kind: 'set', text: 'huoshang' }), { op: 'set', value: 'huoshang' })
  assert.deepEqual(plannedWrite(text, { kind: 'set', text: '  ' }), { op: 'unset' })
  // number: finite → set; blank → unset; garbage → invalid (undefined)
  assert.deepEqual(plannedWrite(num, { kind: 'set', text: '24' }), { op: 'set', value: 24 })
  assert.deepEqual(plannedWrite(num, { kind: 'set', text: '' }), { op: 'unset' })
  assert.equal(plannedWrite(num, { kind: 'set', text: 'abc' }), undefined)
  // toggle / select: carry the staged value verbatim
  assert.deepEqual(plannedWrite(bool, { kind: 'set', value: false }), { op: 'set', value: false })
  assert.deepEqual(plannedWrite(select, { kind: 'set', value: 'volume' }), { op: 'set', value: 'volume' })
  // undefined draft → unset (re-inherit default)
  assert.deepEqual(plannedWrite(text, undefined), { op: 'unset' })
})
