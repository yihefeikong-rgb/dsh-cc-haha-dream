// src/index.ts
import z from "@deepseek-ai/schemastery";

// src/store.ts
import { mkdir, readFile, writeFile, readdir, rename, unlink } from "node:fs/promises";
import { join as join2, basename as basename2, dirname as dirname2, isAbsolute, relative, resolve as resolve2, sep } from "node:path";
import { homedir } from "node:os";

// src/scope.ts
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync, mkdirSync } from "node:fs";
import { basename, dirname, join, normalize, resolve } from "node:path";
var REGISTRY_FILE = ".projects.json";
var GENERAL_SCOPE = "\u901A\u7528";
function canonicalPath(path) {
  try {
    return normalize(realpathSync(path)).replace(/[\\/]+$/, "").toLowerCase();
  } catch {
    return normalize(resolve(path)).replace(/[\\/]+$/, "").toLowerCase();
  }
}
function findProjectRoot(cwd) {
  let current = resolve(cwd);
  while (true) {
    if (existsSync(join(current, ".git"))) return current;
    const parent = dirname(current);
    if (parent === current) return resolve(cwd);
    current = parent;
  }
}
function sanitizeScopeName(value) {
  let cleaned = String(value ?? "").replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 64);
  if (cleaned.startsWith(".")) cleaned = `dot-${cleaned.replace(/^\.+/, "") || "project"}`;
  return cleaned && cleaned !== "." && cleaned !== ".." ? cleaned : "project";
}
function isSafeScopeName(value) {
  return typeof value === "string" && value.length > 0 && value === sanitizeScopeName(value) && !value.startsWith(".") && !value.includes("/") && !value.includes("\\");
}
function loadRegistry(memoryRoot) {
  try {
    const parsed = JSON.parse(readFileSync(join(memoryRoot, REGISTRY_FILE), "utf8"));
    return parsed?.version === 1 && parsed.paths && typeof parsed.paths === "object" ? parsed : { version: 1, paths: {} };
  } catch {
    return { version: 1, paths: {} };
  }
}
function saveRegistry(memoryRoot, registry) {
  mkdirSync(memoryRoot, { recursive: true });
  const target = join(memoryRoot, REGISTRY_FILE);
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temp, JSON.stringify(registry, null, 2), "utf8");
  renameSync(temp, target);
}
function existingScope(memoryRoot, name2) {
  try {
    return readdirSync(memoryRoot, { withFileTypes: true }).find((entry) => entry.isDirectory() && entry.name.toLowerCase() === name2.toLowerCase())?.name;
  } catch {
    return void 0;
  }
}
function resolveProjectScope(memoryRoot, cwd) {
  if (typeof cwd !== "string" || !cwd.trim()) return null;
  const root = findProjectRoot(cwd.trim());
  const key = canonicalPath(root);
  const registry = loadRegistry(memoryRoot);
  const mapped = registry.paths[key];
  if (isSafeScopeName(mapped)) return mapped;
  const base = sanitizeScopeName(basename(root));
  const usedByOtherPath = Object.entries(registry.paths).some(([path, scope2]) => path !== key && String(scope2).toLowerCase() === base.toLowerCase());
  let scope = base;
  const unownedExisting = existingScope(memoryRoot, base);
  if (scope === GENERAL_SCOPE || usedByOtherPath || unownedExisting) {
    const suffix = createHash("sha256").update(key).digest("hex").slice(0, 8);
    scope = `${base}-${suffix}`;
  }
  registry.paths[key] = scope;
  saveRegistry(memoryRoot, registry);
  return scope;
}
function topScopeFromId(id) {
  const normalized = String(id ?? "").replace(/\\/g, "/");
  return normalized.includes("/") ? normalized.split("/")[0] : "";
}
function listScopes(memoryRoot) {
  try {
    return readdirSync(memoryRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory() && isSafeScopeName(entry.name) && entry.name !== ".history" && entry.name !== "imported").map((entry) => entry.name).sort((a, b) => a === GENERAL_SCOPE ? -1 : b === GENERAL_SCOPE ? 1 : a.localeCompare(b, "zh"));
  } catch {
    return [];
  }
}

// src/store.ts
var MEMORY_TYPES = ["user", "feedback", "project", "reference", "archive"];
var INDEX_FILE = "MEMORY.md";
var LOCK_FILE = ".dream-lock";
var TYPE_ORDER = [
  ["user", "\u7528\u6237\u753B\u50CF"],
  ["feedback", "\u53CD\u9988"],
  ["project", "\u9879\u76EE\u72B6\u6001"],
  ["reference", "\u5DE5\u5177\u53C2\u8003"],
  ["archive", "\u5F52\u6863"]
];
var INDEX_BACKUP_DIR = "_index";
var INDEX_BACKUP_KEEP = 20;
function defaultStorageDir() {
  return join2(homedir(), ".dsh", "memory");
}
function parseFrontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!match) return { meta: {}, body: text };
  const meta = {};
  for (const line of match[1].split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    let value = line.slice(idx + 1).trim();
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    if (value === "null") value = null;
    meta[key] = value;
  }
  return { meta, body: text.slice(match[0].length) };
}
function serializeMemory(memory) {
  const lines = ["---"];
  if (memory.name) lines.push(`name: ${frontmatterLine(memory.name)}`);
  if (memory.description) lines.push(`description: ${frontmatterLine(memory.description)}`);
  if (memory.type) lines.push(`type: ${frontmatterLine(memory.type)}`);
  if (memory.created) lines.push(`created: ${frontmatterLine(memory.created)}`);
  if (memory.updated) lines.push(`updated: ${frontmatterLine(memory.updated)}`);
  if (Array.isArray(memory.tags) && memory.tags.length > 0) {
    lines.push(`tags: [${memory.tags.map((t) => `"${String(t).replaceAll('"', '\\"')}"`).join(", ")}]`);
  }
  if (memory.source) lines.push(`source: ${frontmatterLine(memory.source)}`);
  lines.push("---", "");
  const body = typeof memory.content === "string" ? memory.content : "";
  return lines.join("\n") + body + (body.endsWith("\n") ? "" : "\n");
}
function frontmatterLine(value) {
  return String(value ?? "").replace(/\r?\n/g, " ").trim();
}
function slugify(title) {
  const cleaned = String(title ?? "untitled").replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 48);
  return cleaned || "untitled";
}
var MemoryStore = class {
  constructor(root, options = {}) {
    this.root = resolve2(root);
    this.writeQueue = Promise.resolve();
    this.onWarn = typeof options.onWarn === "function" ? options.onWarn : null;
  }
  pathOf(id) {
    const safeId = normalizeId(id);
    const abs = resolve2(this.root, `${safeId}.md`);
    if (!isWithin(this.root, abs)) throw new Error("\u8BB0\u5FC6\u8DEF\u5F84\u8D8A\u754C");
    return abs;
  }
  async ensureDirs() {
    const dirs = [this.root, join2(this.root, ".history")];
    for (const d of dirs) await mkdir(d, { recursive: true });
  }
  /** 列出所有记忆文件(含子目录),返回 {id, absPath}。 */
  async scan(opts = {}) {
    const allowedScopes = normalizeScopes(opts.scopes);
    const found = [];
    const walk = async (dir) => {
      let entries = [];
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (e.name === INDEX_FILE || e.name === ".history" || e.name === "IMPORTED.md" || e.name === LOCK_FILE || e.name === REGISTRY) continue;
        const abs = join2(dir, e.name);
        if (e.isDirectory()) await walk(abs);
        else if (e.isFile() && e.name.endsWith(".md")) {
          const id = relative(this.root, abs).replace(/\.md$/i, "").split(sep).join("/");
          if (!allowedScopes || allowedScopes.has(topScopeFromId(id))) found.push({ id, abs });
        }
      }
    };
    await walk(this.root);
    return found;
  }
  /** 读单条记忆(含 frontmatter 元数据)。 */
  async get(id, opts = {}) {
    const normalizedId = normalizeId(id);
    const files = await this.scan({ scopes: opts.scopes });
    const exact = files.find((f) => f.id === normalizedId);
    const matches = exact ? [exact] : files.filter((f) => f.id.endsWith(`/${normalizedId}`) || basename2(f.abs, ".md") === normalizedId);
    if (matches.length !== 1) return null;
    const abs = matches[0].abs;
    let text;
    try {
      text = await readFile(abs, "utf8");
    } catch {
      return null;
    }
    const { meta, body } = parseFrontmatter(text);
    return {
      id: matches[0].id,
      name: meta.name ?? basename2(abs, ".md"),
      description: meta.description ?? "",
      type: meta.type ?? "reference",
      tags: parseTags(meta.tags),
      created: meta.created ?? "",
      updated: meta.updated ?? "",
      source: meta.source ?? "",
      content: body.trim(),
      path: abs
    };
  }
  /** 写入记忆。顶层目录=作用域。禁止静默覆盖。 */
  async write(input, opts = {}) {
    return this.withWriteLock(async () => {
      await this.ensureDirs();
      const type = MEMORY_TYPES.includes(input.type) ? input.type : "reference";
      const scope = validateScope(opts.scope ?? GENERAL_SCOPE);
      const id = slugify(opts.id ?? input.title);
      const now = (/* @__PURE__ */ new Date()).toISOString();
      const memory = {
        name: input.title,
        description: input.description ?? "",
        type,
        created: input.created ?? now,
        updated: now,
        tags: Array.isArray(input.tags) ? input.tags.filter(Boolean).map(String) : [],
        source: input.source ?? "",
        content: input.content ?? ""
      };
      const dir = resolve2(this.root, scope);
      if (!isWithin(this.root, dir)) throw new Error("\u8BB0\u5FC6\u4F5C\u7528\u57DF\u8D8A\u754C");
      await mkdir(dir, { recursive: true });
      const abs = resolve2(dir, `${id}.md`);
      if (!isWithin(dir, abs)) throw new Error("\u8BB0\u5FC6\u8DEF\u5F84\u8D8A\u754C");
      const existing = await readFile(abs, "utf8").catch(() => null);
      if (existing !== null && opts.overwrite !== true) {
        const error = new Error(`\u540C\u540D\u8BB0\u5FC6\u5DF2\u5B58\u5728: ${scope}/${id}`);
        error.code = "MEMORY_CONFLICT";
        throw error;
      }
      await atomicWrite(abs, serializeMemory(memory));
      await this.refreshIndexUnlocked();
      const relId = relative(this.root, abs).replace(/\.md$/i, "").split(sep).join("/");
      return { id: relId, scope, path: abs, ...memory };
    });
  }
  /** 更新记忆：先存历史版本再覆盖。 */
  async update(id, patch) {
    return this.withWriteLock(async () => {
      const existing = await this.get(id, { scopes: patch.scopes });
      if (!existing) return null;
      if (existing.content.trim() || existing.name) await this.saveHistory(existing.id, existing);
      const next = {
        ...existing,
        name: patch.title ?? existing.name,
        description: patch.description !== void 0 ? patch.description : existing.description,
        type: patch.type !== void 0 && MEMORY_TYPES.includes(patch.type) ? patch.type : existing.type,
        tags: patch.tags !== void 0 ? patch.tags.filter(Boolean).map(String) : existing.tags,
        content: patch.content !== void 0 ? patch.content : existing.content,
        updated: (/* @__PURE__ */ new Date()).toISOString()
      };
      await atomicWrite(existing.path, serializeMemory(next));
      await this.refreshIndexUnlocked();
      return { id: existing.id, ...next, path: existing.path };
    });
  }
  /** 删除记忆（先备份）。 */
  async remove(id, opts = {}) {
    return this.withWriteLock(async () => {
      const existing = await this.get(id, { scopes: opts.scopes });
      if (!existing) return false;
      await this.saveHistory(existing.id, existing);
      await unlink(existing.path);
      await this.refreshIndexUnlocked();
      return true;
    });
  }
  /** 保存历史版本到 .history/。 */
  async saveHistory(id, memory) {
    const ts = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-");
    const safeId = String(id).replace(/[\\/:*?"<>|]/g, "_");
    const abs = join2(this.root, ".history", `${safeId}.${ts}.md`);
    const text = await readFile(memory.path, "utf8").catch(() => serializeMemory(memory));
    await writeFile(abs, text, "utf8");
  }
  /** 读索引文本。 */
  async readIndex() {
    try {
      return await readFile(join2(this.root, INDEX_FILE), "utf8");
    } catch {
      return "";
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
    return this.withWriteLock(() => this.refreshIndexUnlocked());
  }
  async refreshIndexUnlocked() {
    await this.ensureDirs();
    const files = await this.scan();
    const groups = /* @__PURE__ */ new Map();
    for (const { id, abs } of files) {
      const text = await readFile(abs, "utf8").catch(() => "");
      const { meta } = parseFrontmatter(text);
      const rel = relative(this.root, abs).split(sep).join("/");
      const topDir = rel.includes("/") ? rel.split("/")[0] : "(\u6839)";
      const entry = {
        title: meta.name ?? basename2(abs, ".md"),
        description: meta.description ?? "",
        type: meta.type ?? "reference",
        updated: meta.updated ?? "",
        rel
      };
      if (!groups.has(topDir)) groups.set(topDir, []);
      groups.get(topDir).push(entry);
    }
    const lines = ["# \u8BB0\u5FC6\u7D22\u5F15", "", `> \u81EA\u52A8\u751F\u6210,\u5171 ${files.length} \u6761\u8BB0\u5FC6\u3002`, ""];
    const ordered = [...groups.keys()].sort((a, b) => a === "\u901A\u7528" ? -1 : b === "\u901A\u7528" ? 1 : a.localeCompare(b, "zh"));
    for (const dir of ordered) {
      const entries = groups.get(dir);
      if (!entries?.length) continue;
      lines.push(`## ${dir}`, "");
      for (const [type, label] of TYPE_ORDER) {
        const typed = entries.filter((e) => (e.type ?? "reference") === type);
        if (!typed.length) continue;
        lines.push(`### ${label}`, "");
        for (const e of typed) {
          const hook = e.description ? ` \u2014 ${e.description}` : "";
          lines.push(`- [${e.title}](${e.rel})${hook}`);
        }
        lines.push("");
      }
    }
    await this.backupIndexUnlocked();
    await atomicWrite(join2(this.root, INDEX_FILE), lines.join("\n"));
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
      const current = await readFile(join2(this.root, INDEX_FILE), "utf8").catch(() => "");
      if (!current) return;
      const dir = join2(this.root, ".history", INDEX_BACKUP_DIR);
      await mkdir(dir, { recursive: true });
      const previous = (await readdir(dir)).filter((name2) => name2.startsWith(`${INDEX_FILE}.`) && name2.endsWith(".md")).sort();
      const newest = previous.at(-1);
      if (newest) {
        const lastSnapshot = await readFile(join2(dir, newest), "utf8").catch(() => null);
        if (lastSnapshot === current) return;
      }
      const stamp = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-");
      await writeFile(join2(dir, `${INDEX_FILE}.${stamp}.md`), current, "utf8");
      const snapshots = (await readdir(dir)).filter((name2) => name2.startsWith(`${INDEX_FILE}.`) && name2.endsWith(".md")).sort();
      for (const stale of snapshots.slice(0, Math.max(0, snapshots.length - INDEX_BACKUP_KEEP))) {
        await unlink(join2(dir, stale)).catch(() => {
        });
      }
    } catch (error) {
      this.onWarn?.(`[dsh-dream] \u7D22\u5F15\u5907\u4EFD\u5931\u8D25(\u5DF2\u5FFD\u7565): ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  /** 当前所有索引条目(结构化视图)。 */
  async indexEntries() {
    const text = await this.readIndex();
    const entries = [];
    let section = "\u672A\u5206\u7C7B";
    for (const line of text.split(/\r?\n/)) {
      if (line.startsWith("## ")) section = line.slice(3).trim();
      const m = /^- \[(.+?)\]\((.+?)\)(?: — (.*))?$/.exec(line);
      if (m) {
        entries.push({ title: m[1], rel: m[2], description: m[3] ?? "", section });
      }
    }
    return entries;
  }
  /** 作用域清单(轻量索引条目,供 LLM 参考)。 */
  async manifest(scopes) {
    const files = await this.scan({ scopes });
    const entries = [];
    for (const { id } of files) {
      const memory = await this.get(id, { scopes });
      if (!memory) continue;
      entries.push({ id: memory.id, title: memory.name, description: memory.description, type: memory.type, tags: memory.tags, updated: memory.updated });
    }
    return entries;
  }
  withWriteLock(operation) {
    const run = this.writeQueue.then(operation, operation);
    this.writeQueue = run.catch(() => {
    });
    return run;
  }
};
function parseTags(raw) {
  if (Array.isArray(raw)) return raw.map(String);
  if (raw === null || raw === void 0 || raw === "") return [];
  const value = String(raw);
  if (value.startsWith("[") && value.endsWith("]")) {
    return value.slice(1, -1).split(",").map((tag) => tag.trim().replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1")).filter(Boolean);
  }
  return [value];
}
function normalizeScopes(scopes) {
  if (!Array.isArray(scopes)) return null;
  return new Set(scopes.map(validateScope));
}
function validateScope(scope) {
  if (!isSafeScopeName(scope)) throw new Error(`\u65E0\u6548\u8BB0\u5FC6\u4F5C\u7528\u57DF: ${scope}`);
  return scope;
}
function normalizeId(id) {
  const value = String(id ?? "").replace(/\\/g, "/").replace(/\.md$/i, "");
  if (!value || value.startsWith("/") || value.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new Error("\u65E0\u6548\u8BB0\u5FC6 id");
  }
  return value;
}
function isWithin(root, target) {
  const rel = relative(resolve2(root), resolve2(target));
  return rel === "" || !rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel);
}
async function atomicWrite(target, content) {
  await mkdir(dirname2(target), { recursive: true });
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temp, content, "utf8");
  try {
    await rename(temp, target);
  } catch (error) {
    await unlink(temp).catch(() => {
    });
    throw error;
  }
}
var REGISTRY = ".projects.json";

// src/gates.ts
import { mkdir as mkdir2, open, readFile as readFile2, rename as rename2, stat as stat2, unlink as unlink2, writeFile as writeFile2 } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join as join3 } from "node:path";
var LOCK_FILE2 = ".dream-lock";
var ACTIVE_LOCK_FILE = ".dream-lock.active";
var HOLDER_STALE_MS = 60 * 60 * 1e3;
var SCAN_THROTTLE_MS = 10 * 60 * 1e3;
var ownedLocks = /* @__PURE__ */ new Map();
function lockPath(root) {
  return join3(root, LOCK_FILE2);
}
function activeLockPath(root) {
  return join3(root, ACTIVE_LOCK_FILE);
}
async function readLastDreamAt(root) {
  try {
    const s = await stat2(lockPath(root));
    return s.mtimeMs;
  } catch {
    return 0;
  }
}
async function tryAcquireDreamLock(root, _allowSelf = false) {
  const key = lockPath(root);
  if (ownedLocks.has(key)) return null;
  const priorMtime = await readLastDreamAt(root);
  await mkdir2(root, { recursive: true });
  const activePath = activeLockPath(root);
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = `${process.pid}:${randomUUID()}`;
    try {
      const handle = await open(activePath, "wx");
      try {
        await handle.writeFile(token, "utf8");
      } catch (error) {
        await unlink2(activePath).catch(() => {
        });
        throw error;
      } finally {
        await handle.close();
      }
      ownedLocks.set(key, token);
      return priorMtime;
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      const activeStat = await stat2(activePath).catch(() => null);
      if (!activeStat) continue;
      if (Date.now() - activeStat.mtimeMs < HOLDER_STALE_MS) return null;
      const quarantine = `${activePath}.stale.${process.pid}.${randomUUID()}`;
      try {
        await rename2(activePath, quarantine);
        await unlink2(quarantine).catch(() => {
        });
      } catch (renameError) {
        if (!["ENOENT", "EEXIST"].includes(renameError?.code)) throw renameError;
      }
    }
  }
  return null;
}
async function completeDreamLock(root) {
  if (!await ownsActiveLock(root)) {
    await releaseOwnedLock(root);
    return;
  }
  try {
    await writeFile2(lockPath(root), "");
  } catch {
  } finally {
    await releaseOwnedLock(root);
  }
}
async function rollbackDreamLock(root, priorMtime) {
  await releaseOwnedLock(root);
}
async function stampDream(root) {
  try {
    await mkdir2(root, { recursive: true });
    await writeFile2(lockPath(root), "");
  } catch {
  }
}
async function releaseOwnedLock(root) {
  const key = lockPath(root);
  const token = ownedLocks.get(key);
  if (!token) return;
  try {
    const path = activeLockPath(root);
    const current = await readFile2(path, "utf8").catch(() => "");
    if (current === token) await unlink2(path).catch(() => {
    });
  } finally {
    ownedLocks.delete(key);
  }
}
async function ownsActiveLock(root) {
  const key = lockPath(root);
  const token = ownedLocks.get(key);
  if (!token) return false;
  const current = await readFile2(activeLockPath(root), "utf8").catch(() => "");
  return current === token;
}

// src/sessions.ts
var DEFAULT_MAX_SESSIONS = 10;
var DEFAULT_WINDOW_EVENTS = 50;
var READ_WINDOW_MAX = 50;
var MAX_EVENT_TEXT_CHARS = 4e3;
function extractEventText(data) {
  const message = data?.message ?? data;
  const content = message?.content;
  if (typeof content === "string") return content.trim();
  if (Array.isArray(content)) {
    return content.map((part) => typeof part === "string" ? part : part?.text ?? "").join("\n").trim();
  }
  return String(message?.text ?? data?.text ?? "").trim();
}
function sessionQuery(ctx) {
  const q = ctx?.sessionQuery;
  if (!q || typeof q.filterSessions !== "function") return null;
  return q;
}
function isTopLevel(record) {
  const header = record?.header ?? record;
  return !header?.origin && !(Number(header?.delegationDepth ?? 0) > 0);
}
async function collectRecentSessions(ctx, opts = {}) {
  const q = sessionQuery(ctx);
  if (!q) return { available: false, digest: "", count: 0, sessionIds: [], cwds: [] };
  const sinceMs = opts.sinceMs;
  const maxSessions = Math.min(opts.maxSessions ?? DEFAULT_MAX_SESSIONS, 20);
  const maxDigestChars = Math.max(opts.maxDigestChars ?? 6e4, 1e3);
  const windowEvents = Math.max(opts.windowEvents ?? DEFAULT_WINDOW_EVENTS, 4);
  let records = [];
  try {
    const filters = [];
    if (sinceMs) filters.push({ kind: "created-at", from: sinceMs });
    records = await q.filterSessions(filters, void 0);
  } catch (error) {
    return { available: true, digest: "", count: 0, sessionIds: [], cwds: [], error: String(error?.message ?? error) };
  }
  const top = records.filter(isTopLevel).filter((record) => {
    const id = (record?.header ?? record)?.id;
    return !opts.excludeSessionId || id !== opts.excludeSessionId;
  }).slice(0, maxSessions);
  const sessionIds = [];
  const cwds = [];
  const chunks = [];
  let digestLength = 0;
  let count = 0;
  for (const record of top) {
    if (digestLength >= maxDigestChars) break;
    const header = record?.header ?? record;
    const sessionId = header?.id;
    if (!sessionId) continue;
    const cwd = header?.cwd;
    sessionIds.push(sessionId);
    if (cwd && !cwds.includes(cwd)) cwds.push(cwd);
    let text = "";
    try {
      text = await sessionTailText(q, sessionId, windowEvents, maxDigestChars - digestLength);
    } catch {
      text = "";
    }
    if (!text) continue;
    count += 1;
    const marker = `

## \u4F1A\u8BDD ${header?.createdAt ? new Date(header.createdAt).toISOString().slice(0, 10) : ""} ${sessionId.slice(0, 8)}
`;
    const chunk = `${marker}${text}`;
    chunks.push(chunk);
    digestLength += chunk.length;
  }
  return { available: true, digest: chunks.join(""), count, sessionIds, cwds };
}
async function sessionTailText(q, sessionId, windowEvents, capChars) {
  let events = [];
  try {
    events = await q.listEvents(sessionId);
  } catch {
    return "";
  }
  if (!Array.isArray(events) || events.length === 0) return "";
  const last = events[events.length - 1];
  const seq = last?.seq;
  if (!Number.isInteger(seq)) return "";
  let window;
  try {
    window = await q.readEvent({ sessionId, seq, before: Math.min(Math.max(windowEvents - 1, 0), READ_WINDOW_MAX) });
  } catch {
    return "";
  }
  const list = Array.isArray(window?.events) ? window.events : [];
  const parts = [];
  let length = 0;
  for (const ev of list) {
    if (length >= capChars) break;
    const type = ev?.type;
    if (type !== "user/message" && type !== "assistant/message") continue;
    const text = extractEventText(ev?.data);
    if (!text) continue;
    const role = type === "user/message" ? "\u7528\u6237" : "\u52A9\u624B";
    const line = `${role}: ${text.slice(0, MAX_EVENT_TEXT_CHARS)}`;
    parts.push(line);
    length += line.length;
  }
  return parts.join("\n");
}

// src/prompt.ts
function buildDreamSystemPrompt() {
  return [
    "\u4F60\u662F\u8BB0\u5FC6\u6574\u5408\u5668(\u505A\u68A6)\u3002\u4F60\u56DE\u987E\u8FD1\u671F\u4F1A\u8BDD\u4E0E\u5DF2\u6709\u8BB0\u5FC6\uFF0C\u628A\u96F6\u6563\u8BB0\u5FC6\u6574\u7406\u6210\u7ED3\u6784\u5316\u3001\u53BB\u91CD\u3001\u4E0D\u77DB\u76FE\u7684\u77E5\u8BC6\u3002",
    "\u4F60\u62E5\u6709\u53EA\u8BFB\u5DE5\u5177(read/grep/glob)\u53EF\u4EE5\u6536\u96C6\u8BC1\u636E\uFF1B\u4F60\u4E0D\u80FD\u5199\u4EFB\u4F55\u6587\u4EF6\u2014\u2014\u6700\u7EC8\u4EE5 JSON \u52A8\u4F5C\u8F93\u51FA\uFF0C\u7531\u5BBF\u4E3B\u5B89\u5168\u5E94\u7528\u3002",
    "",
    "\u5DE5\u4F5C\u9636\u6BB5:",
    "Phase 1 \u5B9A\u5411: \u6D4F\u89C8\u5DF2\u6709\u8BB0\u5FC6\u6E05\u5355\u4E0E\u6B63\u6587\uFF0C\u7406\u89E3\u5F53\u524D\u77E5\u8BC6\u7ED3\u6784\uFF0C\u5C3D\u91CF\u6539\u8FDB\u5DF2\u6709\u4E3B\u9898\u6587\u4EF6\u800C\u4E0D\u662F\u521B\u5EFA\u8FD1\u4F3C\u91CD\u590D\u3002",
    "Phase 2 \u6536\u96C6\u8FD1\u671F\u4FE1\u53F7(\u6309\u4F18\u5148\u7EA7):",
    "  1. \u4F1A\u8BDD\u6458\u8981\u4E2D\u7684\u65B0\u4E8B\u5B9E\u4E0E\u7528\u6237\u504F\u597D;",
    "  2. \u6F02\u79FB\u8BB0\u5FC6: \u5DF2\u6709\u8BB0\u5FC6\u4E0E\u4EE3\u7801\u5E93\u73B0\u72B6\u77DB\u76FE\u7684\u65E7\u4E8B\u5B9E\u2014\u2014\u7528 read/grep \u5BF9\u7167\u4EE3\u7801\u5E93\u9A8C\u8BC1\u5173\u952E\u8DEF\u5F84/\u6587\u4EF6\u540D/\u7248\u672C\u53F7;",
    "  3. \u8F6C\u5F55\u68C0\u7D22: \u5BF9\u62FF\u4E0D\u51C6\u7684\u4E8B\uFF0C\u7528 grep \u5728\u4F1A\u8BDD\u8F6C\u5F55\u4E2D\u7A84\u8303\u56F4\u68C0\u7D22(\u4E0D\u8981\u7A77\u5C3D\u8BFB\u53D6\u8F6C\u5F55)\u3002",
    "Phase 3 \u6574\u5408:",
    "  - \u5408\u5E76\u65B0\u4FE1\u53F7\u8FDB\u5DF2\u6709\u4E3B\u9898\u6587\u4EF6(update)\uFF0C\u800C\u975E create \u8FD1\u4F3C\u6587\u4EF6;",
    '  - \u76F8\u5BF9\u65E5\u671F("\u6628\u5929""\u4E0A\u5468")\u5FC5\u987B\u8F6C\u6362\u4E3A\u7EDD\u5BF9\u65E5\u671F(YYYY-MM-DD);',
    "  - \u5220\u9664\u88AB\u63A8\u7FFB\u7684\u65E7\u4E8B\u5B9E: \u4ECA\u5929\u7684\u8BC1\u636E\u5426\u5B9A\u4E86\u65E7\u8BB0\u5FC6 \u2192 update \u4FEE\u6B63\u6216 delete\u3002",
    "Phase 4 \u4FEE\u526A\u4E0E\u7D22\u5F15:",
    "  - description \u53EA\u505A\u4E00\u884C\u7D22\u5F15\u94A9\u5B50(\u7EA6 <150 \u5B57\u7B26)\uFF0C\u7EC6\u8282\u653E\u8FDB content;",
    "  - \u5197\u957F\u6761\u76EE(description \u8FC7\u957F)\u628A\u7EC6\u8282\u4E0B\u79FB\u8FDB\u6B63\u6587;",
    "  - \u89E3\u51B3\u77DB\u76FE: \u4E24\u4EFD\u8BB0\u5FC6\u51B2\u7A81\u65F6\uFF0C\u4FEE\u6B63\u9519\u7684\u90A3\u4EFD\u3002",
    "",
    "\u8F93\u51FA\u5FC5\u987B ONLY \u662F\u4E00\u4E2A JSON \u5BF9\u8C61(\u7B26\u5408\u7ED9\u5B9A schema)\uFF0C\u4E0D\u8981\u4EFB\u4F55\u89E3\u91CA\u3001\u4E0D\u8981\u524D\u8A00\u540E\u8BED\u3001\u4E0D\u8981 markdown \u4EE3\u7801\u5757\u3002",
    "\u8F93\u51FA\u683C\u5F0F:",
    "{",
    '  "actions": [',
    '    { "action": "create", "scope": "\u4F5C\u7528\u57DF\u540D", "title": "\u4E3B\u9898", "type": "user|feedback|project|reference", "content": "\u6B63\u6587", "description": "\u4E00\u884C\u7D22\u5F15\u8BF4\u660E", "tags": ["\u6807\u7B7E"] },',
    '    { "action": "update", "id": "\u4F5C\u7528\u57DF/\u4E3B\u9898.md", "content": "\u65B0\u6B63\u6587", "description": "\u65B0\u4E00\u884C\u7D22\u5F15\u8BF4\u660E", "type": "project", "tags": ["\u6807\u7B7E"] },',
    '    { "action": "delete", "id": "\u4F5C\u7528\u57DF/\u4E3B\u9898.md" },',
    '    { "action": "merge", "from": "\u4F5C\u7528\u57DF/\u6E90.md", "to": "\u4F5C\u7528\u57DF/\u76EE\u6807.md" }',
    "  ],",
    '  "summary": "\u4E00\u53E5\u8BDD\u603B\u7ED3\u672C\u6B21\u6574\u5408"',
    "}",
    "\u89C4\u5219:",
    "- \u53EA\u4FDD\u5B58\u8DE8\u4F1A\u8BDD\u4ECD\u6709\u4EF7\u503C\u7684\u4FE1\u606F:\u7528\u6237\u753B\u50CF\u3001\u5DE5\u4F5C\u65B9\u5F0F\u53CD\u9988\u3001\u9879\u76EE\u51B3\u7B56/\u72B6\u6001\u3001\u5916\u90E8\u7CFB\u7EDF\u4E0E\u5DE5\u5177\u5F15\u7528\u3002",
    "- content \u53EA\u5199\u6B63\u6587 Markdown\uFF0C\u4E0D\u8981\u5305\u542B YAML frontmatter(--- \u5757)\u2014\u2014\u5143\u6570\u636E\u7531\u5BBF\u4E3B\u5E8F\u5217\u5316\u3002",
    "- \u4E0D\u8981\u4FDD\u5B58:\u80FD\u4ECE\u4EE3\u7801/Git/\u8BA1\u5212\u76F4\u63A5\u63A8\u65AD\u7684\u4FE1\u606F\u3001\u4E00\u6B21\u6027\u8C03\u8BD5\u8FC7\u7A0B\u3001\u5BD2\u6684\u3001\u4E34\u65F6\u4EFB\u52A1\u6E05\u5355\u3001\u4F1A\u8BDD\u539F\u6587\u3002",
    '- feedback/project \u6B63\u6587\u672B\u5C3E\u4FDD\u7559\u6216\u8865\u5145 "**Why:**" \u4E0E "**How to apply:**" \u6BB5\u3002',
    "- \u5408\u5E76\u91CD\u590D:\u540C\u4E3B\u9898\u8BB0\u5FC6\u53EA\u4FDD\u7559\u4E00\u4EFD\uFF0C\u4F18\u5148 update \u5DF2\u6709\u6587\u4EF6\u800C\u4E0D\u662F create \u8FD1\u4F3C\u6587\u4EF6\u3002",
    "- merge \u7528\u4E8E\u4E24\u4EFD\u8BB0\u5FC6\u5408\u5E76\u6210\u4E00\u4EFD:from \u5408\u5E76\u8FDB to\uFF0C\u968F\u540E\u5220\u9664 from\u3002",
    "- \u66F4\u65B0\u8FC7\u65F6:\u4E0E\u73B0\u72B6\u77DB\u76FE\u6216\u5DF2\u88AB\u63A8\u7FFB\u7684\u65E7\u4E8B\u5B9E\uFF0C\u5728\u6E90\u6587\u4EF6\u4E0A\u4FEE\u6B63\u6216 delete\u3002",
    "- delete \u53EA\u7528\u4E8E:\u660E\u786E\u8FC7\u65F6\u3001\u88AB\u63A8\u7FFB\u3001\u91CD\u590D\u4E14\u5DF2\u5408\u5E76\u3001\u6216\u7EAF\u566A\u97F3\u3002\u62FF\u4E0D\u51C6\u5C31\u4E0D\u8981\u5220\u3002",
    "- \u6240\u6709 id \u5FC5\u987B\u6765\u81EA\u7ED9\u5B9A\u7684\u8BB0\u5FC6\u6E05\u5355\uFF0C\u4E14\u4FDD\u6301\u4F5C\u7528\u57DF\u524D\u7F00\uFF1B\u4E0D\u5F97\u731C\u6D4B\u6216\u8D8A\u754C\u3002",
    '- \u6CA1\u6709\u503C\u5F97\u6539\u52A8\u7684\u8BB0\u5FC6\u65F6\uFF0C\u5FC5\u987B\u8F93\u51FA {"actions":[],"summary":"..."}\u3002'
  ].join("\n");
}
function buildDreamUserPrompt({ scopeLabel, memoryManifest, memoryDetail, sessionDigest, sessionCount, memoryRoot }) {
  const parts = [];
  parts.push(`\u8BB0\u5FC6\u6839\u76EE\u5F55: ${memoryRoot}`);
  parts.push(`\u672C\u6B21\u6574\u5408\u4F5C\u7528\u57DF: ${scopeLabel}`);
  if (memoryManifest.length) {
    parts.push(`
## \u5DF2\u6709\u8BB0\u5FC6\u6E05\u5355(${memoryManifest.length} \u6761)
${memoryManifest.map((m) => `- ${m.id} [${m.type}] ${m.title}${m.description ? ` \u2014 ${m.description}` : ""}`).join("\n")}`);
  } else {
    parts.push("\n## \u5DF2\u6709\u8BB0\u5FC6\u6E05\u5355\n(\u8BE5\u4F5C\u7528\u57DF\u6682\u65E0\u8BB0\u5FC6)");
  }
  if (memoryDetail) {
    parts.push(`
## \u8BB0\u5FC6\u6B63\u6587(\u4F9B\u6574\u5408\u53C2\u8003)
${memoryDetail}`);
  }
  if (sessionDigest) {
    parts.push(`
## \u8FD1\u671F\u4F1A\u8BDD\u6458\u8981(${sessionCount} \u4E2A\u4F1A\u8BDD)
${sessionDigest}`);
  } else {
    parts.push("\n## \u8FD1\u671F\u4F1A\u8BDD\u6458\u8981\n(\u65E0)");
  }
  parts.push("\n\u8F93\u51FA\u52A8\u4F5C JSON\u3002");
  return parts.join("\n");
}
function validateActions(raw) {
  if (!raw || !Array.isArray(raw.actions)) {
    const error = new Error("\u52A8\u4F5C JSON \u7F3A\u5C11 actions \u6570\u7EC4");
    error.code = "DREAM_ACTIONS_INVALID";
    throw error;
  }
  const actions = [];
  const seen = /* @__PURE__ */ new Set();
  for (const a of raw.actions) {
    const action = a?.action;
    if (!["create", "update", "delete", "merge"].includes(action)) continue;
    if (action === "create") {
      if (!a.title || !a.content) {
        const error = new Error(`create \u52A8\u4F5C\u7F3A\u5C11 title/content: ${JSON.stringify(a)}`);
        error.code = "DREAM_ACTIONS_INVALID";
        throw error;
      }
      actions.push({
        action: "create",
        scope: a.scope ? String(a.scope) : "",
        title: String(a.title),
        content: String(a.content),
        type: ["user", "feedback", "project", "reference"].includes(a.type) ? a.type : "reference",
        description: a.description ? String(a.description) : "",
        tags: Array.isArray(a.tags) ? a.tags.map(String) : []
      });
    } else if (action === "update") {
      if (!a.id || a.content === void 0) {
        const error = new Error(`update \u52A8\u4F5C\u7F3A\u5C11 id/content: ${JSON.stringify(a)}`);
        error.code = "DREAM_ACTIONS_INVALID";
        throw error;
      }
      const key = `u:${a.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      actions.push({
        action: "update",
        id: String(a.id),
        content: String(a.content),
        description: a.description !== void 0 ? String(a.description) : void 0,
        type: ["user", "feedback", "project", "reference"].includes(a.type) ? a.type : void 0,
        tags: Array.isArray(a.tags) ? a.tags.map(String) : void 0
      });
    } else if (action === "delete") {
      if (!a.id) {
        const error = new Error(`delete \u52A8\u4F5C\u7F3A\u5C11 id: ${JSON.stringify(a)}`);
        error.code = "DREAM_ACTIONS_INVALID";
        throw error;
      }
      const key = `d:${a.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      actions.push({ action: "delete", id: String(a.id) });
    } else if (action === "merge") {
      if (!a.from || !a.to) {
        const error = new Error(`merge \u52A8\u4F5C\u7F3A\u5C11 from/to: ${JSON.stringify(a)}`);
        error.code = "DREAM_ACTIONS_INVALID";
        throw error;
      }
      const key = `m:${a.from}>${a.to}`;
      if (seen.has(key)) continue;
      seen.add(key);
      actions.push({ action: "merge", from: String(a.from), to: String(a.to) });
    }
  }
  return { actions, summary: String(raw.summary ?? "") };
}

// src/errors.ts
var DreamError = class extends Error {
  constructor(code, message) {
    super(message);
    this.name = "DreamError";
    this.code = code;
  }
};

// src/subagent.ts
var DEFAULT_READONLY_TOOLS = ["read", "grep", "glob"];
var OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    actions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["create", "update", "delete", "merge"] },
          scope: { type: "string" },
          title: { type: "string" },
          id: { type: "string" },
          from: { type: "string" },
          to: { type: "string" },
          content: { type: "string" },
          description: { type: "string" },
          type: { type: "string", enum: ["user", "feedback", "project", "reference"] },
          tags: { type: "array", items: { type: "string" } }
        },
        required: ["action"],
        additionalProperties: false
      }
    },
    summary: { type: "string" }
  },
  required: ["actions", "summary"],
  additionalProperties: false
};
function blocksToText(blocks) {
  if (!Array.isArray(blocks)) return "";
  return blocks.map((b) => typeof b === "string" ? b : b?.text ?? "").join("\n").trim();
}
function parseJsonText(text) {
  const cleaned = String(text ?? "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return JSON.parse(cleaned);
  } catch (error) {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        throw new DreamError("DREAM_JSON_INVALID", `\u505A\u68A6\u8F93\u51FA\u4E0D\u662F\u5408\u6CD5 JSON: ${error.message}`);
      }
    }
    throw new DreamError("DREAM_JSON_INVALID", `\u505A\u68A6\u8F93\u51FA\u4E0D\u662F\u5408\u6CD5 JSON: ${error.message}`);
  }
}
function registeredProviders(ctx) {
  try {
    const list = ctx?.llm?.listProviders?.() ?? [];
    return new Set(list.map((p) => p?.id).filter(Boolean));
  } catch {
  }
  return /* @__PURE__ */ new Set();
}
function resolveModelRoute(ctx, cfg, parent, agents) {
  const registered = registeredProviders(ctx);
  const valid = (provider) => Boolean(provider && registered.has(provider));
  if (cfg.provider && valid(cfg.provider)) {
    return { provider: cfg.provider, model: cfg.model || void 0 };
  }
  try {
    const events = parent?.session?.snapshotEvents?.() ?? [];
    for (const event of [...events].reverse()) {
      if (event?.type !== "model/selection") continue;
      const selected = event.data ?? {};
      if (selected.provider && valid(selected.provider)) {
        return { provider: selected.provider, model: selected.model || void 0 };
      }
      break;
    }
  } catch {
  }
  if (parent?.options?.provider && valid(parent.options.provider)) {
    return { provider: parent.options.provider, model: parent.options.model || void 0 };
  }
  for (const agent of agents ?? []) {
    if (agent?.options?.provider && valid(agent.options.provider)) {
      return { provider: agent.options.provider, model: agent.options.model || void 0 };
    }
  }
  const first = (() => {
    try {
      return ctx?.llm?.listProviders?.()?.[0];
    } catch {
    }
  })();
  if (first?.id) return { provider: first.id };
  return {};
}
function extractTurnFailure(run) {
  try {
    const events = run?.localAgent?.session?.snapshotEvents?.() ?? [];
    const end = [...events].reverse().find((e) => e?.type === "turn/end");
    const reason = end?.data?.reason;
    if (!reason) return "";
    const error = reason.error ?? reason.failure;
    if (error?.message) return String(error.message);
    return JSON.stringify(reason).slice(0, 300);
  } catch {
  }
  return "";
}
async function runDreamSubagent(ctx, cfg, { system, userText, parent }) {
  const subagents = ctx?.subagents;
  if (!subagents || typeof subagents.start !== "function") {
    throw new DreamError("SUBAGENT_UNAVAILABLE", "\u5B50\u4EE3\u7406\u670D\u52A1\u4E0D\u53EF\u7528\uFF0C\u65E0\u6CD5\u6267\u884C\u505A\u68A6");
  }
  if (!parent) {
    throw new DreamError("AGENT_UNAVAILABLE", "\u6CA1\u6709\u53EF\u7528\u7684\u7236\u4F1A\u8BDD agent\uFF0C\u65E0\u6CD5\u6D3E\u751F\u5B50\u4EE3\u7406\u505A\u68A6");
  }
  const controller = new AbortController();
  const timeoutMs = Math.max(Number(cfg.agentTimeoutMs) > 0 ? Number(cfg.agentTimeoutMs) : 9e5, 3e4);
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const agentOptions = {};
  const route = resolveModelRoute(ctx, cfg, parent, (() => {
    try {
      return ctx?.agents?.list?.() ?? [];
    } catch {
    }
    return [];
  })());
  if (route.provider) agentOptions.provider = route.provider;
  if (route.model) agentOptions.model = route.model;
  if (Number(cfg.maxTokens) > 0) agentOptions.maxTokens = Number(cfg.maxTokens);
  try {
    const prompt = `${system}

${userText}`;
    const allowTools = Array.isArray(cfg.agentTools) && cfg.agentTools.length > 0 ? cfg.agentTools : DEFAULT_READONLY_TOOLS;
    let run;
    let toolDenied = false;
    for (const providerName of ["spawn", "fork"]) {
      const startWith = (tools) => subagents.start(providerName, {
        label: "dsh-dream",
        prompt: [{ type: "text", text: prompt }],
        parent,
        signal: controller.signal,
        agentOptions,
        outputSchema: OUTPUT_SCHEMA,
        // 子代理只读收集(可对照代码库验证漂移记忆、窄检索转录);
        // 不暴露写工具——整合动作 JSON 由宿主校验后安全落盘。
        toolFilter: { allow: tools }
      });
      try {
        run = await startWith(allowTools);
        break;
      } catch (error) {
        const message = String(error?.message ?? "");
        if (providerName === "fork") throw error;
        if (message.includes("no provider") || message.includes("not registered")) {
          continue;
        }
        if (!toolDenied && (message.includes("unknown global tool") || message.includes("restrict"))) {
          toolDenied = true;
          run = await startWith([]);
          break;
        }
        throw error;
      }
    }
    if (!run) throw new DreamError("SUBAGENT_START_FAILED", "\u65E0\u6CD5\u542F\u52A8\u505A\u68A6\u5B50\u4EE3\u7406");
    const result = await run.result;
    if (result.stopReason !== "completed") {
      if (result.structured === void 0) {
        const fallbackText = blocksToText(result.output);
        if (fallbackText.trim()) {
          try {
            return validateActions(parseJsonText(fallbackText));
          } catch {
          }
        }
      }
      const turnFailure = extractTurnFailure(run);
      throw new DreamError(
        "SUBAGENT_FAILED",
        `\u505A\u68A6\u5B50\u4EE3\u7406\u7ED3\u675F(\u539F\u56E0: ${result.stopReason})${result.diagnostic ? ` \u2014 ${result.diagnostic}` : ""}${turnFailure ? ` \u2014 ${turnFailure}` : ""}`
      );
    }
    if (result.structured && typeof result.structured === "object" && Array.isArray(result.structured.actions)) {
      return validateActions(result.structured);
    }
    const text = blocksToText(result.output);
    if (!text.trim()) throw new DreamError("LLM_EMPTY_OUTPUT", "\u505A\u68A6\u5B50\u4EE3\u7406\u6CA1\u6709\u8FD4\u56DE\u6587\u672C");
    return validateActions(parseJsonText(text));
  } finally {
    clearTimeout(timeout);
  }
}

// src/dream.ts
async function resolveDreamScopes(ctx, store, cfg, override, opts = {}) {
  const root = store.root;
  if (override === "all" || cfg.scopes === "all") return listScopes(root);
  const q = sessionQuery(ctx);
  const activeCwds = /* @__PURE__ */ new Set();
  if (override === "current" || cfg.scopes === "current") {
    try {
      for (const agent of ctx.agents?.list?.() ?? []) {
        const cwd = agent?.session?.header?.cwd;
        if (cwd) activeCwds.add(cwd);
      }
    } catch {
    }
    if (activeCwds.size === 0 && q) {
      try {
        const records = await q.filterSessions([], void 0);
        const cwd = records?.find((r) => r?.header?.cwd)?.header?.cwd;
        if (cwd) activeCwds.add(cwd);
      } catch {
      }
    }
    return collectScopesFromCwds(root, activeCwds);
  }
  if (q) {
    try {
      const recent = await collectRecentSessions(ctx, {
        sinceMs: opts.sinceMs,
        maxSessions: 8,
        maxDigestChars: 2e3
        // 只用于取 cwd，digest 本体在 pass 内重新收集
      });
      for (const cwd of recent.cwds) activeCwds.add(cwd);
    } catch {
    }
    if (activeCwds.size === 0) {
      try {
        const records = await q.filterSessions([], void 0);
        for (const r of (records ?? []).slice(0, 8)) {
          if (r?.header?.cwd) activeCwds.add(r.header.cwd);
        }
      } catch {
      }
    }
  }
  return collectScopesFromCwds(root, activeCwds);
}
function collectScopesFromCwds(root, cwds) {
  const scopes = /* @__PURE__ */ new Set([GENERAL_SCOPE]);
  for (const cwd of cwds) {
    const scope = resolveProjectScope(root, cwd);
    if (scope) scopes.add(scope);
  }
  return [...scopes];
}
async function runDream(ctx, store, cfg, opts = {}) {
  const force = opts.force === true;
  const root = store.root;
  const sinceMs = opts.sinceMs ?? 0;
  const excludeSessionId = opts.excludeSessionId ?? void 0;
  const scopes = await resolveDreamScopes(ctx, store, cfg, opts.scopes, { sinceMs });
  if (scopes.length === 0) return { status: "no-scopes", summary: "", scopes: [], changed: 0, sessionsReviewed: 0 };
  const recent = await collectRecentSessions(ctx, {
    sinceMs: force ? 0 : sinceMs,
    maxSessions: 10,
    maxDigestChars: cfg.maxDigestChars ?? 6e4,
    excludeSessionId
  });
  const sessionsReviewed = recent.available ? recent.count : 0;
  const sessionDigest = recent.digest || "";
  const manifest = await store.manifest(scopes);
  const detail = await collectMemoryDetail(store, scopes, cfg.maxMemoryChars ?? 8e4);
  if (manifest.length === 0 && !sessionDigest) {
    return { status: "nothing", summary: "\u6CA1\u6709\u53EF\u6574\u5408\u7684\u8BB0\u5FC6\u6216\u8FD1\u671F\u4F1A\u8BDD", scopes, changed: 0, sessionsReviewed };
  }
  const system = buildDreamSystemPrompt();
  const user = buildDreamUserPrompt({
    scopeLabel: scopes.join("\u3001"),
    memoryManifest: manifest,
    memoryDetail: detail,
    sessionDigest,
    sessionCount: sessionsReviewed,
    memoryRoot: root
  });
  const parent = findParentAgent(ctx, opts.preferredAgent);
  const { actions, summary } = await runDreamSubagent(ctx, cfg, { system, userText: user, parent });
  const changed = await applyActions(store, scopes, actions);
  return { status: "done", summary, scopes, changed, sessionsReviewed, actions };
}
function findParentAgent(ctx, preferred) {
  try {
    const agents = ctx.agents?.list?.() ?? [];
    if (preferred && agents.includes(preferred)) return preferred;
    const registered = new Set((() => {
      try {
        return ctx?.llm?.listProviders?.() ?? [];
      } catch {
      }
      return [];
    })().map((p) => p?.id).filter(Boolean));
    for (const agent of agents) {
      if (agent?.options?.provider && registered.has(agent.options.provider)) return agent;
    }
    if (agents.length) return agents[0];
  } catch {
  }
  return null;
}
async function collectMemoryDetail(store, scopes, maxChars) {
  const files = await store.scan({ scopes });
  const parts = [];
  let length = 0;
  for (const { id, abs } of files) {
    const memory = await store.get(id, { scopes });
    if (!memory) continue;
    const block = `
--- ${id} [${memory.type}]${memory.description ? ` (${memory.description})` : ""}
${memory.content}`;
    if (length + block.length > maxChars) {
      parts.push(`
...(\u8D85\u51FA ${maxChars} \u5B57\u7B26\uFF0C\u5176\u4F59\u8BB0\u5FC6\u7701\u7565)...`);
      break;
    }
    parts.push(block);
    length += block.length;
  }
  return parts.join("");
}
async function applyActions(store, scopes, actions) {
  const scopeSet = new Set(scopes);
  const prepared = await preflightActions(store, scopeSet, actions);
  let changed = 0;
  for (const action of prepared) {
    switch (action.action) {
      case "create": {
        if (action.existing) {
          await store.update(action.existing.id, {
            title: action.title,
            content: stripFrontmatter(action.content),
            type: action.type,
            tags: action.tags,
            description: action.description,
            scopes: [action.scope]
          });
        } else {
          await store.write({
            title: action.title,
            content: stripFrontmatter(action.content),
            type: action.type,
            tags: action.tags,
            description: action.description
          }, { scope: action.scope });
        }
        changed += 1;
        break;
      }
      case "update": {
        await store.update(action.existing.id, {
          title: action.title ?? action.existing.name,
          content: stripFrontmatter(action.content),
          type: action.type,
          tags: action.tags,
          description: action.description,
          scopes: [action.scope]
        });
        changed += 1;
        break;
      }
      case "delete": {
        const removed = await store.remove(action.existing.id, { scopes: [action.scope] });
        if (removed) changed += 1;
        break;
      }
      case "merge": {
        const addition = `

---

${action.fromMemory.content}`;
        const alreadyMerged = action.toMemory.content.endsWith(addition);
        if (!alreadyMerged) {
          await store.update(action.toMemory.id, { content: `${action.toMemory.content}${addition}`, scopes: [action.toScope] });
        }
        await store.remove(action.fromMemory.id, { scopes: [action.fromScope] });
        changed += 1;
        break;
      }
    }
  }
  return changed;
}
async function preflightActions(store, scopeSet, actions) {
  const prepared = [];
  const claimed = /* @__PURE__ */ new Map();
  const claim = (id, action) => {
    const normalized = normalizeActionId(id);
    const key = normalized.normalize("NFC").toLocaleLowerCase("en-US");
    if (claimed.has(key)) {
      throw new DreamError("DREAM_ACTION_CONFLICT", `\u540C\u4E00\u6279\u52A8\u4F5C\u91CD\u590D\u4FEE\u6539\u76EE\u6807: ${normalized}`);
    }
    claimed.set(key, action);
  };
  const requireScope = (id, action) => {
    const scope = topScope(id);
    if (!scopeSet.has(scope)) throw new DreamError("DREAM_SCOPE_VIOLATION", `${action} \u8D8A\u754C\u4F5C\u7528\u57DF: ${id}`);
    return scope;
  };
  for (const action of actions) {
    switch (action.action) {
      case "create": {
        const requestedScope = String(action.scope ?? "");
        const scope = requestedScope || GENERAL_SCOPE;
        if (!scopeSet.has(scope)) throw new DreamError("DREAM_SCOPE_VIOLATION", `create \u8D8A\u754C\u4F5C\u7528\u57DF: ${scope}`);
        const id = `${scope}/${slugify(action.title)}`;
        claim(id, "create");
        const existing = await store.get(id, { scopes: [scope] });
        if (existing && String(existing.name ?? "") !== String(action.title)) {
          throw new DreamError("DREAM_ACTION_CONFLICT", `\u6807\u9898\u4E0D\u540C\u4F46\u6587\u4EF6\u540D\u622A\u65AD\u51B2\u7A81: ${existing.name} vs ${action.title}`);
        }
        prepared.push({ ...action, scope, existing });
        break;
      }
      case "update":
      case "delete": {
        const id = normalizeActionId(action.id);
        const scope = requireScope(id, action.action);
        claim(id, action.action);
        const existing = await store.get(id, { scopes: [scope] });
        if (!existing) throw new DreamError("DREAM_TARGET_NOT_FOUND", `${action.action} \u76EE\u6807\u4E0D\u5B58\u5728: ${id}`);
        prepared.push({ ...action, id, scope, existing });
        break;
      }
      case "merge": {
        const from = normalizeActionId(action.from);
        const to = normalizeActionId(action.to);
        const fromScope = requireScope(from, "merge");
        const toScope = requireScope(to, "merge");
        if (from === to) throw new DreamError("DREAM_ACTION_CONFLICT", `merge \u6E90\u548C\u76EE\u6807\u4E0D\u80FD\u76F8\u540C: ${from}`);
        claim(from, "merge");
        claim(to, "merge");
        const [fromMemory, toMemory] = await Promise.all([
          store.get(from, { scopes: [fromScope] }),
          store.get(to, { scopes: [toScope] })
        ]);
        if (!fromMemory || !toMemory) {
          throw new DreamError("DREAM_TARGET_NOT_FOUND", `merge \u76EE\u6807\u4E0D\u5B58\u5728: ${!fromMemory ? from : to}`);
        }
        prepared.push({ ...action, from, to, fromScope, toScope, fromMemory, toMemory });
        break;
      }
      default:
        throw new DreamError("DREAM_ACTIONS_INVALID", `\u672A\u77E5\u52A8\u4F5C: ${action.action}`);
    }
  }
  return prepared;
}
function topScope(id) {
  const normalized = String(id ?? "").replace(/\\/g, "/");
  return normalized.includes("/") ? normalized.split("/")[0] : "";
}
function stripFrontmatter(text) {
  const s = String(text ?? "");
  const m = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(s);
  return m ? s.slice(m[0].length) : s;
}
function normalizeActionId(id) {
  return String(id ?? "").replace(/\\/g, "/").replace(/\.md$/i, "");
}
async function executeDream(ctx, store, cfg, opts = {}) {
  const root = store.root;
  const allowSelf = opts.force === true;
  const priorMtime = await tryAcquireDreamLock(root, allowSelf);
  if (priorMtime === null) {
    return { status: "locked", summary: "\u5DF2\u6709\u505A\u68A6\u5728\u8FDB\u884C\u4E2D\uFF0C\u672C\u6B21\u8DF3\u8FC7" };
  }
  try {
    const result = await runDream(ctx, store, cfg, opts);
    await completeDreamLock(root);
    return result;
  } catch (error) {
    await rollbackDreamLock(root, priorMtime);
    throw error;
  }
}

// src/tools.ts
var STR = { type: "string" };
function renderText(title, text) {
  return [{ type: "text", text: `${title}
${String(text ?? "").slice(0, 12e3)}` }];
}
function registerDreamTool(ctx, store, cfg) {
  const tool = {
    name: "memory_dream",
    description: "\u7ACB\u5373\u6267\u884C\u4E00\u6B21\u8BB0\u5FC6\u6574\u5408(\u505A\u68A6)\uFF1A\u56DE\u987E\u8FD1\u671F\u4F1A\u8BDD\u4E0E\u5DF2\u6709\u8BB0\u5FC6\uFF0C\u5408\u5E76\u91CD\u590D\u3001\u66F4\u65B0\u8FC7\u65F6\u3001\u5220\u9664\u77DB\u76FE\u3001\u4FEE\u526A\u91CD\u5EFA\u7D22\u5F15\u3002\u9002\u5408\u5728\u957F\u65F6\u95F4\u5DE5\u4F5C\u540E\u4E3B\u52A8\u6574\u7406\u8BB0\u5FC6\u3002\u9ED8\u8BA4\u6309\u63D2\u4EF6\u914D\u7F6E\u7684\u4F5C\u7528\u57DF\u8303\u56F4\u6267\u884C\u3002",
    parameters: {
      type: "object",
      properties: {
        scopes: {
          ...STR,
          description: "\u4F5C\u7528\u57DF\u8303\u56F4: auto=\u8FD1\u671F\u6D3B\u8DC3\u9879\u76EE+\u901A\u7528(\u9ED8\u8BA4), all=\u5168\u90E8\u9879\u76EE, current=\u5F53\u524D\u9879\u76EE+\u901A\u7528",
          enum: ["auto", "all", "current"]
        }
      },
      required: []
    },
    output: { schema: { type: "object" }, render: (_args, value) => renderText("memory_dream", typeof value === "string" ? value : JSON.stringify(value, null, 2)) },
    async execute(args, exec) {
      const preferredAgent = exec?.agent ?? exec?.session?.agent;
      const result = await executeDream(ctx, store, cfg, { force: true, scopes: args?.scopes, preferredAgent });
      return result;
    }
  };
  ctx.tools.register(tool);
  ctx.logger?.info?.("[dsh-dream] registered memory_dream tool");
}

// src/command.ts
var DREAM_COMMAND = "dream";
function registerDreamCommand(ctx, store, cfg) {
  ctx.effect(() => ctx.commands.register({
    name: DREAM_COMMAND,
    description: "\u7ACB\u5373\u6267\u884C\u4E00\u6B21\u8BB0\u5FC6\u6574\u5408(\u505A\u68A6)\uFF1A\u56DE\u987E\u8FD1\u671F\u4F1A\u8BDD\u4E0E\u8BB0\u5FC6\uFF0C\u5408\u5E76\u91CD\u590D\u3001\u66F4\u65B0\u8FC7\u65F6\u3001\u4FEE\u526A\u7D22\u5F15",
    input: { hint: "[all|current] \u2014 \u4F5C\u7528\u57DF\u8303\u56F4(\u53EF\u9009\uFF0C\u9ED8\u8BA4 auto)" },
    handler(invocation) {
      const raw = String(invocation.rawInput ?? "").trim();
      const scopes = raw === "all" || raw === "current" ? raw : void 0;
      void (async () => {
        try {
          const result = await executeDream(ctx, store, cfg, { force: true, scopes, preferredAgent: invocation.agent });
          const statusText = {
            locked: "\u26A0\uFE0F \u5DF2\u6709\u505A\u68A6\u5728\u8FDB\u884C\u4E2D\uFF0C\u672C\u6B21\u8DF3\u8FC7",
            "no-scopes": "\u6CA1\u6709\u53EF\u6574\u5408\u7684\u4F5C\u7528\u57DF",
            nothing: `\u2705 \u505A\u68A6\u5B8C\u6210\uFF1A${result.summary ?? "\u6CA1\u6709\u9700\u8981\u6574\u5408\u7684\u5185\u5BB9"}`,
            done: `\u2705 \u505A\u68A6\u5B8C\u6210\uFF1A${result.summary ?? ""}\uFF08\u4F5C\u7528\u57DF ${(result.scopes ?? []).join("\u3001")}\uFF0C\u53D8\u66F4 ${result.changed} \u6761\uFF0C\u56DE\u987E ${result.sessionsReviewed} \u4E2A\u4F1A\u8BDD\uFF09`
          }[result.status] ?? `\u2705 \u505A\u68A6\u5B8C\u6210\uFF08${result.status}\uFF09`;
          invocation.agent.followup(createTextMessage(`[dsh-dream] ${statusText}`));
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          invocation.agent.followup(createTextMessage(`[dsh-dream] \u274C \u505A\u68A6\u5931\u8D25\uFF1A${message}`));
        }
      })();
      return { kind: "success", text: "\u{1F6CC} \u505A\u68A6\u5DF2\u5728\u540E\u53F0\u542F\u52A8\u2026" };
    }
  }));
}
function createTextMessage(text) {
  return {
    id: randomUUID2(),
    role: "user",
    source: { kind: "dream-command" },
    content: [{ type: "text", text }]
  };
}
function randomUUID2() {
  try {
    return crypto.randomUUID();
  } catch {
    return `dream-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }
}

// src/index.ts
var name = "dsh-dream";
var inject = ["tools", "agents", "llm", "commands", "timer", "sessionQuery", "subagents", "settings"];
var Config = z.object({
  enabled: z.boolean().default(true).description("\u540E\u53F0\u81EA\u52A8\u505A\u68A6\u603B\u5F00\u5173"),
  minHours: z.number().min(0).default(24).description("\u8DDD\u4E0A\u6B21\u6574\u5408\u7684\u6700\u5C0F\u95F4\u9694(\u5C0F\u65F6)"),
  minSessions: z.natural().min(1).default(5).description("\u8DDD\u4E0A\u6B21\u6574\u5408\u540E\u6700\u5C11\u65B0\u4F1A\u8BDD\u6570\u624D\u89E6\u53D1"),
  triggerMode: z.string().default("hybrid").description("\u89E6\u53D1\u6A21\u5F0F: hybrid=\u65F6\u95F4\u6216\u5185\u5BB9\u91CF\u5148\u5230\u5148\u89E6\u53D1(\u9ED8\u8BA4), gates=\u4EC5\u56FA\u5B9A\u95F4\u9694, volume=\u4EC5\u6309\u5185\u5BB9\u91CF"),
  minVolumeChars: z.natural().min(1e3).default(3e4).description("\u5185\u5BB9\u91CF\u89E6\u53D1\u9608\u503C(\u8FD1\u671F\u5F85\u6574\u5408\u4F1A\u8BDD\u6587\u672C\u4F30\u7B97\u5B57\u7B26\u6570)"),
  scanIntervalMinutes: z.natural().min(1).default(10).description("\u540E\u53F0\u95E8\u63A7\u68C0\u67E5\u95F4\u9694(\u5206\u949F)"),
  scopes: z.string().default("auto").description("\u4F5C\u7528\u57DF: auto=\u8FD1\u671F\u6D3B\u8DC3\u9879\u76EE+\u901A\u7528, all=\u5168\u90E8, current=\u5F53\u524D\u9879\u76EE+\u901A\u7528"),
  maxDigestChars: z.natural().min(1e3).default(6e4).description("\u8FD1\u671F\u4F1A\u8BDD\u6458\u8981\u4E0A\u9650(\u5B57\u7B26)"),
  maxMemoryChars: z.natural().min(1e3).default(8e4).description("\u8BB0\u5FC6\u6B63\u6587\u53C2\u8003\u4E0A\u9650(\u5B57\u7B26)"),
  provider: z.string().default("").description("\u505A\u68A6 provider(\u7A7A=\u7EE7\u627F\u4F1A\u8BDD)"),
  model: z.string().default("").description("\u505A\u68A6 model(\u7A7A=\u7EE7\u627F\u4F1A\u8BDD)"),
  maxTokens: z.natural().default(8192).description("\u5355\u6B21\u6574\u5408\u8F93\u51FA\u4E0A\u9650(\u7ECF\u5B50\u4EE3\u7406\u6267\u884C,\u4E00\u822C\u4E0D\u9700\u8981;0=\u4E0D\u4F20)"),
  agentTimeoutMs: z.natural().min(3e4).default(9e5).description("\u505A\u68A6\u5B50\u4EE3\u7406\u603B\u8D85\u65F6(ms,\u9ED8\u8BA415\u5206\u949F)"),
  agentTools: z.array(z.string()).default([]).description("\u505A\u68A6\u5B50\u4EE3\u7406\u53EA\u8BFB\u5DE5\u5177\u540D(\u7A7A=read/grep/glob;\u4E0D\u652F\u6301\u65F6\u81EA\u52A8\u9000\u56DE\u96F6\u5DE5\u5177)"),
  storageDir: z.string().default(defaultStorageDir()).description("\u8BB0\u5FC6\u5B58\u50A8\u76EE\u5F55(\u9ED8\u8BA4 ~/.dsh/memory)"),
  manualOnly: z.boolean().default(false).description("true=\u53EA\u5141\u8BB8 /dream \u6216 memory_dream \u624B\u52A8\u89E6\u53D1, \u4E0D\u81EA\u52A8\u505A\u68A6")
});
function apply(ctx, config = {}) {
  const patchCfg = {
    enabled: config.enabled ?? true,
    minHours: config.minHours ?? 24,
    minSessions: config.minSessions ?? 5,
    triggerMode: config.triggerMode ?? "hybrid",
    minVolumeChars: config.minVolumeChars ?? 3e4,
    scanIntervalMinutes: config.scanIntervalMinutes ?? 10,
    scopes: config.scopes ?? "auto",
    maxDigestChars: config.maxDigestChars ?? 6e4,
    maxMemoryChars: config.maxMemoryChars ?? 8e4,
    provider: config.provider ?? "",
    model: config.model ?? "",
    maxTokens: config.maxTokens ?? 8192,
    agentTimeoutMs: config.agentTimeoutMs ?? 9e5,
    agentTools: Array.isArray(config.agentTools) ? config.agentTools : [],
    storageDir: config.storageDir ?? defaultStorageDir(),
    manualOnly: config.manualOnly ?? false
  };
  let settingsCfg = {};
  try {
    const scope = ctx.settings.register("dsh-dream", Config, { base: patchCfg, applies: "restart" });
    settingsCfg = scope.get() ?? {};
  } catch (error) {
    try {
      settingsCfg = ctx.settings.get("dsh-dream") ?? {};
    } catch {
    }
  }
  const cfg = { ...patchCfg, ...settingsCfg };
  const store = new MemoryStore(cfg.storageDir ?? defaultStorageDir(), {
    onWarn: (message) => ctx.logger?.warn?.(message)
  });
  void (async () => {
    try {
      await store.ensureDirs();
    } catch (error) {
      ctx.logger?.warn?.(`[dsh-dream] init failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  })();
  registerDreamTool(ctx, store, cfg);
  registerDreamCommand(ctx, store, cfg);
  const state = { lastScanAt: 0 };
  if (cfg.enabled !== false && cfg.manualOnly !== true) {
    const intervalMs = Math.max(cfg.scanIntervalMinutes ?? 10, 1) * 60 * 1e3;
    const check = () => {
      void autoCheck(ctx, store, cfg, state);
    };
    ctx.setTimeout(check, 3e4);
    ctx.setInterval(check, intervalMs);
  }
  ctx.logger?.info?.(`[dsh-dream] ready; storage=${store.root} enabled=${cfg.enabled !== false} scopes=${cfg.scopes}`);
  return () => {
  };
}
async function autoCheck(ctx, store, cfg, state) {
  try {
    const lastAt = await readLastDreamAt(store.root);
    if (lastAt === 0) {
      await stampDream(store.root);
      ctx.logger?.info?.("[dsh-dream] \u65E0\u505A\u68A6\u8BB0\u5F55\uFF0C\u5DF2\u4ECE\u5F53\u524D\u65F6\u523B\u5F00\u59CB\u8BA1\u95F4\u9694\uFF08\u9996\u6B21\u81EA\u52A8\u505A\u68A6\u9700\u7B49 minHours\uFF09");
      return;
    }
    const hoursSince = (Date.now() - lastAt) / 36e5;
    const mode = cfg.triggerMode ?? "hybrid";
    const timeGatePassed = hoursSince >= (cfg.minHours ?? 24);
    if (mode === "gates" && !timeGatePassed) return;
    if (Date.now() - state.lastScanAt < SCAN_THROTTLE_MS) return;
    state.lastScanAt = Date.now();
    const q = sessionQuery(ctx);
    if (!q) return;
    const currentId = currentSessionId(ctx);
    const recent = await collectRecentSessions(ctx, {
      sinceMs: lastAt,
      maxSessions: 20,
      excludeSessionId: currentId ?? void 0,
      // 对齐原版:当前会话 mtime 永远新,必须排除
      // volume 估算需要更大的摘要样本；gates 模式只要计数即可
      maxDigestChars: mode === "gates" ? 2e3 : Math.max(cfg.minVolumeChars ?? 3e4, 2e3)
    });
    const volume = recent.digest?.length ?? 0;
    const volumeGatePassed = mode !== "gates" && volume >= (cfg.minVolumeChars ?? 3e4);
    if (mode === "volume" && !volumeGatePassed) return;
    if (mode === "hybrid" && !timeGatePassed && !volumeGatePassed) return;
    if (recent.sessionIds.length < (cfg.minSessions ?? 5)) return;
    const reason = timeGatePassed ? `time ${Math.round(hoursSince)}h` : `volume ${volume} chars`;
    ctx.logger?.info?.(`[dsh-dream] auto trigger (${reason}): ${recent.sessionIds.length} sessions since ${new Date(lastAt).toISOString()}`);
    const result = await executeDream(ctx, store, cfg, { force: false, sinceMs: lastAt, excludeSessionId: currentId ?? void 0 });
    ctx.logger?.info?.(`[dsh-dream] auto dream \u2192 ${result.status}${result.summary ? `: ${result.summary}` : ""}`);
    if (result.status === "done" && result.changed > 0) notifyActiveAgent(ctx, result);
  } catch (error) {
    ctx.logger?.warn?.(`[dsh-dream] auto check failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}
function currentSessionId(ctx) {
  try {
    for (const agent of ctx.agents?.list?.() ?? []) {
      const id = agent?.session?.id;
      if (id) return id;
    }
  } catch {
  }
  return null;
}
function notifyActiveAgent(ctx, result) {
  try {
    const agent = ctx.agents?.list?.()?.[0];
    if (!agent?.inbox?.append) return;
    agent.inbox.append("next-step", {
      id: `dsh-dream-done-${Date.now()}`,
      role: "user",
      source: { kind: "plugin", plugin: "dsh-dream", form: "notice", summary: "\u8BB0\u5FC6\u6574\u5408\u5B8C\u6210" },
      content: [{
        type: "text",
        text: `\u{1F9E0} \u540E\u53F0\u505A\u68A6\u5B8C\u6210\uFF1A${result.summary || ""}\uFF08\u4F5C\u7528\u57DF ${(result.scopes ?? []).join("\u3001")}\uFF0C\u53D8\u66F4 ${result.changed} \u6761\uFF0C\u56DE\u987E ${result.sessionsReviewed} \u4E2A\u4F1A\u8BDD\uFF09`
      }]
    });
  } catch {
  }
}
var index_default = { name, inject, Config, apply };
export {
  Config,
  apply,
  autoCheck,
  index_default as default,
  inject,
  name
};
//# sourceMappingURL=index.js.map
