#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';

const LEGACY_ALIAS = 'auto-review-default';
const SKILL_NAME = 'dsh-auto-review-default';
const OLD_SKILL_NAME = 'auto-review-default';
const BACKEND_MARKER = 'auto-review-default:backend:v3';
const CLIENT_MARKER = 'auto-review-default:client:v3';
const SETTINGS_MARKER = 'auto-review-default:settings:v3';
const STATE_ENV = 'DSH_AUTO_REVIEW_DEFAULT_STATE';

class UserError extends Error {}

const lines = (...values) => values.join('\n');

const STATE_HELPERS = lines(
  'function autoReviewDefaultStatePath() {',
  `\treturn process.env.${STATE_ENV} || join(process.env.DSH_HOME || join(homedir(), ".dsh"), "skills", "${SKILL_NAME}", ".state.json");`,
  '}',
  'function autoReviewDefaultSelected() {',
  '\ttry {',
  '\t\tconst state = JSON.parse(readFileSync(autoReviewDefaultStatePath(), "utf8"));',
  '\t\treturn state?.version === 1 && state?.selection === "auto";',
  '\t} catch {',
  '\t\treturn false;',
  '\t}',
  '}',
);

const SETTINGS_STATE_HELPERS = lines(
  'function autoReviewDefaultStatePath() {',
  `\treturn process.env.${STATE_ENV} || join(process.env.DSH_HOME || join(homedir(), ".dsh"), "skills", "${SKILL_NAME}", ".state.json");`,
  '}',
  'function autoReviewDefaultSelected() {',
  '\ttry {',
  '\t\tconst state = JSON.parse(readFileSync(autoReviewDefaultStatePath(), "utf8"));',
  '\t\treturn state?.version === 1 && state?.selection === "auto";',
  '\t} catch {',
  '\t\treturn false;',
  '\t}',
  '}',
  'function writeAutoReviewDefaultSelection(selected) {',
  '\tconst file = autoReviewDefaultStatePath();',
  '\tif (!selected) {',
  '\t\trmSync(file, { force: true });',
  '\t\treturn;',
  '\t}',
  '\tmkdirSync(dirname(file), { recursive: true });',
  '\tconst temp = file + "." + process.pid + ".tmp";',
  '\ttry {',
  '\t\twriteFileSync(temp, JSON.stringify({ version: 1, selection: "auto" }) + "\\n", { encoding: "utf8", mode: 384 });',
  '\t\trenameSync(temp, file);',
  '\t} finally {',
  '\t\trmSync(temp, { force: true });',
  '\t}',
  '}',
);

const BACKEND_REPLACEMENTS = [
  {
    label: '导入与偏好读取',
    from: 'import { APPROVAL_POLICIES, setApprovalPolicy } from "@deepseek-ai/dsh-user-approval";',
    to: lines(
      'import { APPROVAL_POLICIES, setApprovalPolicy } from "@deepseek-ai/dsh-user-approval";',
      'import { readFileSync } from "node:fs";',
      'import { homedir } from "node:os";',
      'import { join } from "node:path";',
      `/* ${BACKEND_MARKER} */`,
      STATE_HELPERS,
    ),
  },
  {
    label: '默认权限解析',
    from: lines(
      '\t\t\tthis.defaultSettings = () => {',
      '\t\t\t\tconst defaultPreset = config.defaultPreset.get() ?? inferredDefault;',
      '\t\t\t\tif (!Object.hasOwn(this.presets, defaultPreset)) throw new Error(`permission: unknown default preset "${defaultPreset}"`);',
      '\t\t\t\treturn { defaultPreset };',
      '\t\t\t};',
    ),
    to: lines(
      '\t\t\tthis.defaultSettings = () => {',
      '\t\t\t\tconst defaultPreset = config.defaultPreset.get() ?? inferredDefault;',
      '\t\t\t\tif (!Object.hasOwn(this.presets, defaultPreset)) throw new Error(`permission: unknown default preset "${defaultPreset}"`);',
      '\t\t\t\tif (this.autoAdmit !== void 0 && autoReviewDefaultSelected()) {',
      '\t\t\t\t\tthis.autoAdmit();',
      '\t\t\t\t\treturn { defaultPreset: "auto" };',
      '\t\t\t\t}',
      '\t\t\t\treturn { defaultPreset };',
      '\t\t\t};',
    ),
  },
  {
    label: '默认可选列表',
    from: '\t\t\t\tdefaultOptions: Object.keys(this.presets).map((name) => this.optionOf(name)),',
    to: '\t\t\t\tdefaultOptions: this.names.map((name) => this.optionOf(name)),',
  },
];

const CLIENT_REPLACEMENTS = [
  {
    label: '标记',
    from: 'const AUTO_REVIEW_PRESET=`auto`;',
    to: `const AUTO_REVIEW_PRESET=\`auto\`;/* ${CLIENT_MARKER} */`,
  },
  {
    label: '显示名',
    from: 'function displayPermissionPreset(value,name,t){const key=PRESET_LABEL_KEYS.get(value);',
    to: 'function displayPermissionPreset(value,name,t){if(value===`auto`)return t?.(`auto.label`)??`自动审查`;const key=PRESET_LABEL_KEYS.get(value);',
  },
  {
    label: '确认状态',
    from: 'const[open,setOpen]=(0,react.useState)(false);const[confirmingFullAccess,setConfirmingFullAccess]=(0,react.useState)(false);const[acknowledged,setAcknowledged]=(0,react.useState)(false);',
    to: 'const[open,setOpen]=(0,react.useState)(false);const[confirmingFullAccess,setConfirmingFullAccess]=(0,react.useState)(false);const[acknowledged,setAcknowledged]=(0,react.useState)(false);const[pendingPreset,setPendingPreset]=(0,react.useState)(FULL_ACCESS_PRESET);',
  },
  {
    label: '触发确认',
    from: 'if(id===`danger-full-access`){setAcknowledged(false);setConfirmingFullAccess(true);return}select(id)',
    to: 'if(id===`danger-full-access`||id===`auto`){setPendingPreset(id);setAcknowledged(false);setConfirmingFullAccess(true);return}select(id)',
  },
  {
    label: '确认提交',
    from: 'const confirmFullAccess=(0,react.useCallback)(()=>{setAcknowledged(false);setConfirmingFullAccess(false);select(FULL_ACCESS_PRESET)},[select]);',
    to: 'const confirmFullAccess=(0,react.useCallback)(()=>{setAcknowledged(false);setConfirmingFullAccess(false);select(pendingPreset)},[pendingPreset,select]);',
  },
  {
    label: '风险说明',
    from: 'title:t(`confirm.title`),description:t(`confirm.description`),acknowledgeLabel:t(`confirm.acknowledge`),cancelLabel:t(`confirm.cancel`),closeLabel:t(`close`),confirmLabel:t(`confirm.enable`),acknowledged,disabled:!state.writable||state.status===`saving`,onAcknowledgedChange:setAcknowledged,onCancel:cancelFullAccess,onConfirm:confirmFullAccess',
    to: 'title:t(pendingPreset===`auto`?`auto.confirm.title`:`confirm.title`),description:t(pendingPreset===`auto`?`auto.confirm.description`:`confirm.description`),acknowledgeLabel:t(pendingPreset===`auto`?`auto.confirm.acknowledge`:`confirm.acknowledge`),cancelLabel:t(`confirm.cancel`),closeLabel:t(`close`),confirmLabel:t(pendingPreset===`auto`?`auto.confirm.enable`:`confirm.enable`),acknowledged,disabled:!state.writable||state.status===`saving`,onAcknowledgedChange:setAcknowledged,onCancel:cancelFullAccess,onConfirm:confirmFullAccess',
  },
  {
    label: '风险文案字典',
    from: 'ctx.effect(()=>ctx.locale.register(`settings.permission`,{zh,en,ja,es,fr,de,ru,pt}),`ui-permission: settings row dictionaries`);',
    to: 'for(const [lang,dictionary] of Object.entries(accessDictionaries)){const settingsDictionary={zh,en,ja,es,fr,de,ru,pt}[lang];for(const key of [`auto.label`,`auto.badge`,`auto.description`,`auto.confirm.title`,`auto.confirm.description`,`auto.confirm.acknowledge`,`auto.confirm.enable`])settingsDictionary[key]=dictionary[key]}ctx.effect(()=>ctx.locale.register(`settings.permission`,{zh,en,ja,es,fr,de,ru,pt}),`ui-permission: settings row dictionaries`);',
  },
];

const SETTINGS_REPLACEMENTS = [
  {
    label: '导入与偏好存储',
    from: lines(
      'import { existsSync } from "node:fs";',
      'import { readFile, rename } from "node:fs/promises";',
      'import { join } from "node:path";',
    ),
    to: lines(
      'import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";',
      'import { readFile, rename } from "node:fs/promises";',
      'import { homedir } from "node:os";',
      'import { dirname, join } from "node:path";',
      `/* ${SETTINGS_MARKER} */`,
      SETTINGS_STATE_HELPERS,
    ),
  },
  {
    label: '设置视图偏好覆盖',
    from: '\t\t\tconst value = projectForm(form, plainConfig(entry.fiber.effectiveConfig));',
    to: lines(
      '\t\t\tconst value = projectForm(form, plainConfig(entry.fiber.effectiveConfig));',
      '\t\t\tif (entry.options.id === "permission" && autoReviewDefaultSelected() && this.ownerContext.get("permissionPresets")?.defaultPreset === "auto") value.defaultPreset = "auto";',
    ),
  },
  {
    label: '拦截默认权限保存',
    from: lines(
      '\tasync mutate(ns, ops, expectedRevision) {',
      '\t\tawait this.write(ns, (current, base, schema) => ops.reduce((value, op) => {',
    ),
    to: lines(
      '\tasync mutate(ns, ops, expectedRevision) {',
      '\t\tif (ns === "permission") {',
      '\t\t\tconst defaultOps = ops.filter((op) => Array.isArray(op.path) && op.path.length === 1 && op.path[0] === "defaultPreset");',
      '\t\t\tconst last = defaultOps.at(-1);',
      '\t\t\tconst selectingAuto = last?.op === "set" && last.value === "auto";',
      '\t\t\tconst leavingAuto = last !== void 0 && !selectingAuto && autoReviewDefaultSelected();',
      '\t\t\tif (selectingAuto || leavingAuto) {',
      '\t\t\t\tconst descriptor = this.describe().find((row) => row.ns === ns);',
      '\t\t\t\tif (descriptor === void 0) throw new Error("No configurable permission settings");',
      '\t\t\t\tif (expectedRevision !== void 0 && descriptor.revision !== expectedRevision) throw new SettingsConflictError(ns, expectedRevision, descriptor.revision);',
      '\t\t\t\tif (selectingAuto) {',
      '\t\t\t\t\tconst permissionPresets = this.ownerContext.get("permissionPresets");',
      '\t\t\t\t\tif (permissionPresets === void 0 || !permissionPresets.names.includes("auto")) throw new Error("permission: Auto review is not available");',
      '\t\t\t\t\twriteAutoReviewDefaultSelection(true);',
      '\t\t\t\t} else {',
      '\t\t\t\t\twriteAutoReviewDefaultSelection(false);',
      '\t\t\t\t}',
      '\t\t\t\tconst previous = this.revisions.get(ns);',
      '\t\t\t\tif (previous !== void 0) {',
      '\t\t\t\t\tconst revision = previous.revision + 1;',
      '\t\t\t\t\tthis.revisions.set(ns, { ...previous, revision });',
      '\t\t\t\t\tthis.ownerContext.emit("settings/document-updated", ns, revision);',
      '\t\t\t\t\tif (expectedRevision !== void 0) expectedRevision = revision;',
      '\t\t\t\t}',
      '\t\t\t\tif (selectingAuto) return;',
      '\t\t\t}',
      '\t\t}',
      '\t\tawait this.write(ns, (current, base, schema) => ops.reduce((value, op) => {',
    ),
  },
];

const BUILTIN_PRESETS = {
  'read-only': { sandbox: 'read-only', approval: 'ask' },
  'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
  'danger-full-access': { sandbox: 'danger-full-access', approval: 'never' },
};

const TARGETS = [
  { kind: 'backend', pkg: '@deepseek-ai/dsh-permission-presets', file: 'lib/index.js', marker: BACKEND_MARKER, replacements: BACKEND_REPLACEMENTS, label: '后端权限服务' },
  { kind: 'client', pkg: '@deepseek-ai/dsh-client-ui-permission-presets', file: 'lib/client.js', marker: CLIENT_MARKER, replacements: CLIENT_REPLACEMENTS, label: '设置页前端' },
  { kind: 'settings', pkg: '@deepseek-ai/dsh-settings', file: 'lib/index.js', marker: SETTINGS_MARKER, replacements: SETTINGS_REPLACEMENTS, label: '设置保存服务' },
];

function parseArgs(argv) {
  const options = {
    mode: 'apply',
    dryRun: false,
    json: false,
    installDir: process.env.DSH_INSTALL_DIR || '',
    profileDir: process.env.DSH_PROFILE_DIR || '',
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === 'apply' || arg === 'undo' || arg === 'status') options.mode = arg;
    else if (arg === '--undo') options.mode = 'undo';
    else if (arg === '--status') options.mode = 'status';
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--help' || arg === '-h') options.mode = 'help';
    else if (arg === '--install-dir' || arg === '--profile-dir') {
      const value = argv[index + 1];
      if (!value) throw new UserError(`${arg} 缺少路径`);
      if (arg === '--install-dir') options.installDir = value;
      else options.profileDir = value;
      index += 1;
    } else {
      throw new UserError(`未知参数：${arg}`);
    }
  }
  return options;
}

function loadYaml(profileDir, dshRequire) {
  const profileRequire = createRequire(path.join(profileDir, 'package.json'));
  let yaml;
  try {
    yaml = profileRequire('yaml');
  } catch {
    try {
      const appBootRequire = createRequire(dshRequire.resolve('@deepseek-ai/dsh-app-boot/package.json'));
      yaml = appBootRequire('yaml');
    } catch {
      throw new UserError('找不到 YAML 解析依赖；请在当前 DSH 会话内运行此 skill。');
    }
  }
  let util;
  try {
    util = profileRequire('yaml/util');
  } catch {
    try {
      util = createRequire(dshRequire.resolve('@deepseek-ai/dsh-app-boot/package.json'))('yaml/util');
    } catch {
      util = null;
    }
  }
  return { yaml, stringifyString: util?.stringifyString };
}

function yamlOptions(loaded) {
  const { yaml, stringifyString } = loaded;
  return {
    schema: 'core',
    customTags: [{
      tag: 'tag:yaml.org,2002:js',
      identify: (value) => value !== null && typeof value === 'object' && typeof value.__jsExpr === 'string',
      resolve: (source) => ({ __jsExpr: source }),
      stringify: (item, ctx, onComment, onChompKeep) => {
        const scalar = new yaml.Scalar(item.value.__jsExpr);
        return stringifyString(Object.assign(scalar, { type: item.type }), ctx, onComment, onChompKeep);
      },
    }],
  };
}

function autoReviewDefaultStatePath() {
  return process.env[STATE_ENV] || path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'skills', SKILL_NAME, '.state.json');
}

function legacyAutoReviewDefaultStatePath() {
  if (process.env[STATE_ENV]) return undefined;
  return path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'skills', OLD_SKILL_NAME, '.state.json');
}

function resolveContext(options) {
  if (!options.installDir) throw new UserError('未找到 DSH_INSTALL_DIR；请在 DSH 会话内运行此 skill。');
  const installDir = fs.realpathSync.native(path.resolve(options.installDir));
  if (installDir.toLowerCase().includes('app.asar')) {
    throw new UserError('当前是 app.asar 打包安装，本 skill 只支持可写的 web/npm 安装。');
  }
  const profileDir = path.resolve(options.profileDir || path.join(os.homedir(), '.dsh', 'profiles', process.env.DSH_PROFILE || 'web'));
  const patchPath = path.join(profileDir, 'cordis.patch.yml');
  if (!fs.existsSync(patchPath)) throw new UserError(`找不到 profile 补丁：${patchPath}`);
  const dshRequire = createRequire(path.join(installDir, 'package.json'));
  const installManifest = JSON.parse(fs.readFileSync(path.join(installDir, 'package.json'), 'utf8'));
  if (installManifest.name !== '@deepseek-ai/dsh') throw new UserError('DSH_INSTALL_DIR 不是 @deepseek-ai/dsh 安装目录。');
  const homePatch = path.join(path.dirname(path.dirname(profileDir)), 'cordis.patch.yml');
  if (fs.existsSync(homePatch) && /^\s*-\s*id:\s*permission\s*$/m.test(fs.readFileSync(homePatch, 'utf8'))) {
    throw new UserError('检测到 home patch 覆盖 permission 配置，当前 skill 不处理这种布局；未写入任何文件。');
  }
  const loaded = loadYaml(profileDir, dshRequire);
  if (!loaded.stringifyString) throw new UserError('YAML 依赖不完整；请在当前 DSH 会话内运行此 skill。');
  const target = {
    installDir,
    profileDir,
    patchPath,
    statePath: autoReviewDefaultStatePath(),
    legacyStatePath: legacyAutoReviewDefaultStatePath(),
    yaml: loaded.yaml,
    yamlOpts: yamlOptions(loaded),
    dshVersion: installManifest.version,
  };
  for (const spec of TARGETS) {
    const pkgFile = dshRequire.resolve(`${spec.pkg}/package.json`);
    const file = path.join(path.dirname(pkgFile), spec.file);
    if (!fs.existsSync(file)) throw new UserError(`找不到目标文件：${file}`);
    target[spec.kind] = file;
  }
  return target;
}

function replaceOnce(text, from, to, label) {
  const first = text.indexOf(from);
  if (first < 0) throw new UserError(`代码结构不匹配（${label}）；未写入任何文件。`);
  if (text.indexOf(from, first + from.length) >= 0) throw new UserError(`代码结构不唯一（${label}）；未写入任何文件。`);
  return text.slice(0, first) + to + text.slice(first + from.length);
}

function applyReplacements(text, replacements, name) {
  let result = text;
  for (const replacement of replacements) {
    const changed = replaceOnce(result, replacement.from, replacement.to, `${name} / ${replacement.label}`);
    if (changed === result) throw new UserError(`${name} 的补丁没有产生变化；未写入任何文件。`);
    result = changed;
  }
  return result;
}

function revertReplacements(text, replacements, name) {
  let result = text;
  for (const replacement of [...replacements].reverse()) {
    result = replaceOnce(result, replacement.to, replacement.from, `${name} 撤销 / ${replacement.label}`);
  }
  return result;
}

function verifyPatched(text, spec) {
  if (text.split(spec.marker).length !== 2) throw new UserError(`${spec.label} 的补丁标记异常；未写入任何文件。`);
  revertReplacements(text, spec.replacements, spec.label);
}

function upgradeV2Patch(text, spec) {
  const oldMarker = `auto-review-default:${spec.kind}:v2`;
  if (!text.includes(oldMarker)) return undefined;
  let upgraded = replaceOnce(text, oldMarker, spec.marker, `${spec.label} 旧补丁迁移`);
  if (spec.kind !== 'client') {
    upgraded = replaceOnce(
      upgraded,
      '"skills", "auto-review-default", ".state.json"',
      `"skills", "${SKILL_NAME}", ".state.json"`,
      `${spec.label} 偏好路径迁移`,
    );
  }
  verifyPatched(upgraded, spec);
  return upgraded;
}

function looksNativeBackend(text) {
  if (TARGETS[0] && text.includes(BACKEND_MARKER)) return false;
  const catalogStart = text.indexOf('catalog() {');
  const catalog = catalogStart >= 0 ? text.slice(catalogStart, catalogStart + 700) : '';
  const advertisesAuto = /this\.names\.map/.test(catalog)
    && /defaultOptions:\s*(?:options|this\.names\.map|this\.names\b)/.test(catalog);
  const start = text.indexOf('this.defaultSettings = () => {');
  const block = start >= 0 ? text.slice(start, start + 720) : '';
  const oldGuard = /if \(!Object\.hasOwn\(this\.presets, defaultPreset\)\)/.test(block);
  const acceptsAuto = block.length > 0 && !oldGuard && /specOf|this\.names|AUTO_PRESET/.test(block);
  return advertisesAuto && acceptsAuto;
}

function parsePatch(text, target) {
  const document = target.yaml.parseDocument(text, target.yamlOpts);
  const issues = [...document.errors, ...document.warnings];
  if (issues.length > 0) throw new UserError(`无法解析 profile 补丁：${issues[0].message}`);
  if (document.contents === null || !target.yaml.isSeq(document.contents)) {
    throw new UserError('profile 补丁不是顶层列表；未写入任何文件。');
  }
  return document;
}

function permissionRow(document, target) {
  const rows = document.contents.items.filter((node) => target.yaml.isMap(node) && node.get('id') === 'permission');
  if (rows.length > 1) throw new UserError('profile 补丁中有多个 permission 配置；未写入任何文件。');
  return rows[0];
}

function configOf(row, document) {
  if (!row) return {};
  const node = row.get('config', true);
  if (node === undefined || node === null) return {};
  if (typeof node.toJS !== 'function' || typeof node.items === 'undefined') return null;
  const value = node.toJS(document);
  if (value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new UserError('permission 配置格式异常；未写入任何文件。');
  return value;
}

function hasLegacyAlias(config) {
  return config !== null && config !== undefined
    && (config.defaultPreset === LEGACY_ALIAS || (config.presets !== undefined && config.presets !== null && typeof config.presets === 'object' && Object.hasOwn(config.presets, LEGACY_ALIAS)));
}

function cleanupLegacyAlias(document, target) {
  const row = permissionRow(document, target);
  if (!row) return false;
  const config = configOf(row, document);
  if (config === null || !hasLegacyAlias(config)) return false;
  if (config.defaultPreset === LEGACY_ALIAS) delete config.defaultPreset;
  if (config.presets && typeof config.presets === 'object') {
    delete config.presets[LEGACY_ALIAS];
    if (Object.keys(config.presets).length === 0 || isDeepStrictEqual(config.presets, BUILTIN_PRESETS)) delete config.presets;
  }
  if (Object.keys(config).length === 0) document.contents.items.splice(document.contents.items.indexOf(row), 1);
  else row.set('config', document.createNode(config));
  return true;
}

function render(document) {
  const output = document.toString({ lineWidth: 80 });
  return output.endsWith('\n') ? output : `${output}\n`;
}

function syntaxCheck(text, name) {
  const temp = path.join(os.tmpdir(), `auto-review-default-${process.pid}-${Math.random().toString(16).slice(2)}.mjs`);
  try {
    fs.writeFileSync(temp, text, 'utf8');
    const result = spawnSync(process.execPath, ['--check', temp], { encoding: 'utf8' });
    if (result.status !== 0) throw new UserError(`${name} 修改后未通过语法检查；未写入任何文件。`);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function atomicWrite(file, text) {
  const temp = `${file}.auto-review-default.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temp, text, 'utf8');
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function buildPlan(target, mode) {
  const originals = { backend: fs.readFileSync(target.backend, 'utf8'), client: fs.readFileSync(target.client, 'utf8'), settings: fs.readFileSync(target.settings, 'utf8') };
  const source = { patch: fs.readFileSync(target.patchPath, 'utf8') };
  const marked = {};
  const migrated = new Set();
  for (const spec of TARGETS) {
    const original = originals[spec.kind];
    if (original.includes(spec.marker)) {
      verifyPatched(original, spec);
      source[spec.kind] = original;
      marked[spec.kind] = true;
    } else {
      const upgraded = upgradeV2Patch(original, spec);
      source[spec.kind] = upgraded ?? original;
      marked[spec.kind] = upgraded !== undefined;
      if (marked[spec.kind]) migrated.add(spec.kind);
    }
  }
  const native = !marked.backend && looksNativeBackend(source.backend);
  const document = parsePatch(source.patch, target);
  const legacyAlias = hasLegacyAlias(configOf(permissionRow(document, target), document));
  const preferencePaths = [...new Set([target.statePath, target.legacyStatePath].filter(Boolean))];
  const existingPreferencePaths = preferencePaths.filter((file) => fs.existsSync(file));
  const preference = existingPreferencePaths.length > 0;

  if (mode === 'status') {
    const state = native ? 'native' : TARGETS.every((spec) => marked[spec.kind]) ? 'applied'
      : TARGETS.some((spec) => marked[spec.kind]) ? 'partial' : 'not-applied';
    return { action: 'status', status: state, native, legacyAlias, preference, changed: [] };
  }

  const changes = [];
  const addWrite = (kind, file, before, after) => {
    if (before !== after) changes.push({ kind, op: 'write', file, before, after });
  };

  if (mode === 'undo') {
    for (const spec of TARGETS) {
      if (!marked[spec.kind]) continue;
      addWrite(spec.kind, target[spec.kind], originals[spec.kind], revertReplacements(source[spec.kind], spec.replacements, spec.label));
    }
    const cleanup = parsePatch(source.patch, target);
    if (cleanupLegacyAlias(cleanup, target)) addWrite('profile', target.patchPath, source.patch, render(cleanup));
    for (const file of existingPreferencePaths) changes.push({ kind: 'preference', op: 'delete', file });
    const codeChanged = changes.some((change) => ['backend', 'client', 'settings'].includes(change.kind));
    return { action: 'undo', status: changes.length ? 'undone' : 'already-clean', native, legacyAlias, preference, changed: changes, restartRequired: codeChanged };
  }

  if (native) {
    for (const spec of TARGETS) {
      if (!marked[spec.kind] || spec.kind === 'backend') continue;
      addWrite(spec.kind, target[spec.kind], originals[spec.kind], revertReplacements(source[spec.kind], spec.replacements, spec.label));
    }
    const cleanup = parsePatch(source.patch, target);
    if (cleanupLegacyAlias(cleanup, target)) addWrite('profile', target.patchPath, source.patch, render(cleanup));
    for (const file of existingPreferencePaths) changes.push({ kind: 'preference', op: 'delete', file });
    return { action: 'apply', status: changes.length ? 'native-cleanup' : 'native', native, legacyAlias, preference, changed: changes, restartRequired: false };
  }

  for (const spec of TARGETS) {
    if (marked[spec.kind]) {
      if (migrated.has(spec.kind)) addWrite(spec.kind, target[spec.kind], originals[spec.kind], source[spec.kind]);
    } else {
      addWrite(spec.kind, target[spec.kind], originals[spec.kind], applyReplacements(source[spec.kind], spec.replacements, spec.label));
    }
  }
  const cleanup = parsePatch(source.patch, target);
  if (cleanupLegacyAlias(cleanup, target)) addWrite('profile', target.patchPath, source.patch, render(cleanup));
  for (const file of existingPreferencePaths) changes.push({ kind: 'preference', op: 'delete', file });
  const codeChanged = changes.some((change) => ['backend', 'client', 'settings'].includes(change.kind));
  const status = changes.length === 0 ? 'already-applied'
    : codeChanged ? 'applied'
      : changes.some((change) => change.kind === 'profile') ? 'legacy-cleaned' : 'selection-cleared';
  return { action: 'apply', status, native, legacyAlias, preference, changed: changes, restartRequired: codeChanged };
}

function validatePlan(plan, target) {
  for (const change of plan.changed) {
    if (change.op !== 'write') continue;
    if (change.kind === 'profile') {
      const document = parsePatch(change.after, target);
      if (hasLegacyAlias(configOf(permissionRow(document, target), document))) throw new UserError('旧临时预设清理校验失败；未写入任何文件。');
    } else {
      const spec = TARGETS.find((item) => item.kind === change.kind);
      syntaxCheck(change.after, spec.label);
    }
  }
}

function commitPlan(plan) {
  const written = [];
  try {
    for (const change of plan.changed) {
      if (change.op !== 'write') continue;
      atomicWrite(change.file, change.after);
      written.push(change);
    }
  } catch (error) {
    for (const change of written.reverse()) {
      try { atomicWrite(change.file, change.before); } catch { /* original error wins */ }
    }
    throw error;
  }
  for (const change of plan.changed) {
    if (change.op === 'delete') fs.rmSync(change.file, { force: true });
  }
}

function labelsFor(plan) {
  if (plan.action === 'status') {
    const names = { native: '已原生支持', applied: '三个补丁已就位', partial: '仅部分补丁在位', 'not-applied': '尚未应用' };
    const extras = [];
    if (plan.legacyAlias) extras.push('profile 有旧临时预设残留');
    if (plan.preference) extras.push('存在自动审查偏好');
    return [`状态：${names[plan.status]}${extras.length ? `；${extras.join('，')}` : ''}`];
  }
  const kinds = new Set(plan.changed.map((change) => change.kind));
  if (plan.action === 'undo') {
    if (plan.status === 'already-clean') return ['状态：没有需要撤销的改动'];
    const out = ['状态：已撤销', '已恢复安装目录补丁、旧临时预设残留和偏好。'];
    out.push(plan.restartRequired
      ? '后端补丁恢复后请重启 DSH Web 宿主一次；前端通常会自动热更新。'
      : '偏好与旧配置已清理，不需要重启即可不再生效。');
    return out;
  }
  if (plan.native) {
    if (plan.status === 'native') return ['状态：DSH 已原生支持，无需补丁'];
    return ['状态：DSH 已原生支持，已清理本 skill 的残留', '没有自动选择原生「自动」；请在设置中自行选择并确认。'];
  }
  if (plan.status === 'already-applied') {
    return ['状态：补丁已就位，无需重复写入', '若尚自补丁写入后未重启 DSH Web 宿主，请重启一次；仅刷新页面不够。'];
  }
  if (plan.status === 'selection-cleared') {
    return ['状态：已清除自动审查默认选择，补丁保持就位', '新会话回到原生默认权限；如设置页仍显示旧值，刷新页面即可，无需重启。'];
  }
  if (plan.status === 'legacy-cleaned') {
    return ['状态：已清理旧版残留，补丁保持就位', 'profile 不再包含自动审查预设；刷新页面或等待配置热更新即可。'];
  }
  const out = ['状态：已应用'];
  if (kinds.has('backend')) out.push('后端权限服务补丁已写入');
  if (kinds.has('client')) out.push('设置页自动审查显示与风险确认已写入');
  if (kinds.has('settings')) out.push('设置保存拦截已写入（偏好不写 profile）');
  if (kinds.has('profile')) out.push('已清理 profile 中旧版临时预设残留');
  if (kinds.has('preference')) out.push('已清除上次默认选择，重跑后需重新选择');
  out.push('下一步：重启 DSH Web 宿主一次，再到设置中选择「自动审查」并确认；仅刷新页面不够。');
  return out;
}

function printResult(plan, options, extra = {}) {
  const messages = labelsFor(plan);
  if (options.json) {
    console.log(JSON.stringify({
      ok: true,
      action: plan.action,
      status: plan.status,
      native: plan.native,
      legacyAlias: plan.legacyAlias,
      preference: plan.preference,
      dryRun: options.dryRun,
      changed: plan.changed.map((change) => change.kind),
      restartRequired: plan.restartRequired ?? false,
      ...extra,
      messages,
    }, null, 2));
    return;
  }
  console.log(messages.join('\n'));
  if (options.dryRun) console.log('dry-run：仅检查，没有写入文件。');
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
    if (options.mode === 'help') {
      console.log('用法：node auto-review-default.mjs [apply|--undo|--status] [--dry-run] [--json]');
      return;
    }
    const target = resolveContext(options);
    const plan = buildPlan(target, options.mode);
    if (options.mode !== 'status') validatePlan(plan, target);
    if (options.mode !== 'status' && !options.dryRun && plan.changed.length > 0) commitPlan(plan);
    printResult(plan, options, { dshVersion: target.dshVersion });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (options?.json) console.log(JSON.stringify({ ok: false, error: message }, null, 2));
    else console.error(`错误：${message}`);
    process.exitCode = 1;
  }
}

main();
