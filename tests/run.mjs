import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { after, test } from 'node:test';

const script = fileURLToPath(new URL('../scripts/auto-review-default.mjs', import.meta.url));
const actualInstall = process.env.DSH_INSTALL_DIR;
const actualProfile = process.env.DSH_PROFILE_DIR;
assert.ok(actualInstall, 'Run tests from a DSH Web/CLI session: DSH_INSTALL_DIR is required.');
assert.ok(actualProfile, 'Run tests from a DSH profile: DSH_PROFILE_DIR is required.');

const STATE_ENV = 'DSH_AUTO_REVIEW_DEFAULT_STATE';
const ACTUAL_STATE_ENV = process.env[STATE_ENV];
const actualReq = createRequire(path.join(actualInstall, 'package.json'));
const profileRequire = createRequire(path.join(actualProfile, 'package.json'));
const yaml = profileRequire('yaml');
const { stringifyString } = profileRequire('yaml/util');
const yamlDir = locatePackageDir(profileRequire.resolve('yaml'), 'yaml');
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-auto-review-default-tests-'));
const baseProfileText = '# test profile\n- id: locale\n  name: "@deepseek-ai/dsh-client-locale"\n  config:\n    preference: zh\n';
let fixtureCounter = 0;
let pristine;
let actualNative;

after(() => {
  if (ACTUAL_STATE_ENV === undefined) delete process.env[STATE_ENV];
  else process.env[STATE_ENV] = ACTUAL_STATE_ENV;
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

function locatePackageDir(entry, expectedName) {
  let dir = path.dirname(fs.realpathSync(entry));
  for (;;) {
    const manifest = path.join(dir, 'package.json');
    if (fs.existsSync(manifest) && JSON.parse(fs.readFileSync(manifest, 'utf8')).name === expectedName) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error(`Cannot locate package ${expectedName}`);
    dir = parent;
  }
}

function hash(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function yamlOptions() {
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

function parsePatch(file) {
  const doc = yaml.parseDocument(fs.readFileSync(file, 'utf8'), yamlOptions());
  assert.deepEqual(doc.errors, []);
  return doc;
}

function permissionConfig(file) {
  const doc = parsePatch(file);
  const row = doc.contents.items.find((item) => yaml.isMap(item) && item.get('id') === 'permission');
  return row?.get('config', true)?.toJS(doc) ?? null;
}

function editPermission(file, callback) {
  const doc = parsePatch(file);
  const rows = doc.contents.items.filter((row) => yaml.isMap(row) && row.get('id') === 'permission');
  assert.ok(rows.length <= 1);
  const row = rows[0];
  const before = row ? row.get('config', true)?.toJS(doc) ?? {} : {};
  const config = callback(before);
  if (!row) doc.contents.items.push(doc.createNode({ id: 'permission', config }));
  else if (config === null) doc.contents.items.splice(doc.contents.items.indexOf(row), 1);
  else row.set('config', doc.createNode(config));
  fs.writeFileSync(file, doc.toString({ lineWidth: 80 }));
}

function addLegacyAlias(file, defaultSelected = true) {
  editPermission(file, () => ({
    ...(defaultSelected ? { defaultPreset: 'auto-review-default' } : {}),
    presets: {
      'read-only': { sandbox: 'read-only', approval: 'ask' },
      'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
      'danger-full-access': { sandbox: 'danger-full-access', approval: 'never' },
      'auto-review-default': {
        sandbox: 'workspace-write',
        approval: 'ask',
        name: '自动审查（未生效，当前按工作区内修改）',
        description: '重跑 auto-review-default skill 并重启 DSH 后启用自动审查。',
      },
    },
  }));
}

function linkDirectory(target, link) {
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
}

function linkDependencies(install, names) {
  for (const dep of names) {
    let entry;
    try { entry = actualReq.resolve(`${dep}/package.json`); }
    catch { entry = actualReq.resolve(dep); }
    linkDirectory(locatePackageDir(entry, dep), path.join(install, 'node_modules', dep));
  }
}

function writePreference(f, selected = true) {
  if (!selected) {
    fs.rmSync(f.state, { force: true });
    return;
  }
  fs.mkdirSync(path.dirname(f.state), { recursive: true });
  fs.writeFileSync(f.state, JSON.stringify({ version: 1, selection: 'auto' }));
}

function createFixture(profileText = baseProfileText) {
  fixtureCounter += 1;
  const root = path.join(tempRoot, `fixture-${fixtureCounter}`);
  const install = path.join(root, 'install');
  const profile = path.join(root, 'profile');
  fs.cpSync(path.join(tempRoot, 'base-install'), install, { recursive: true });
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(path.join(profile, 'package.json'), JSON.stringify({ name: 'test-profile', private: true }));
  fs.writeFileSync(path.join(profile, 'cordis.patch.yml'), profileText);
  linkDirectory(yamlDir, path.join(profile, 'node_modules', 'yaml'));
  return {
    root,
    install,
    profile,
    backend: path.join(install, 'node_modules/@deepseek-ai/dsh-permission-presets/lib/index.js'),
    client: path.join(install, 'node_modules/@deepseek-ai/dsh-client-ui-permission-presets/lib/client.js'),
    settings: path.join(install, 'node_modules/@deepseek-ai/dsh-settings/lib/index.js'),
    patch: path.join(profile, 'cordis.patch.yml'),
    state: path.join(root, 'skill-state.json'),
  };
}

function run(f, args) {
  const result = spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8',
    env: { ...process.env, DSH_INSTALL_DIR: f.install, DSH_PROFILE_DIR: f.profile, [STATE_ENV]: f.state },
  });
  let json = null;
  try { json = JSON.parse(result.stdout); } catch { /* asserted by caller */ }
  return { ...result, json };
}

function setupBaseline() {
  const fixtureRoot = fileURLToPath(new URL('./fixtures/legacy-0.4.0-alpha.2/', import.meta.url));
  const baseInstall = path.join(tempRoot, 'base-install');
  const baseProfile = path.join(tempRoot, 'base-profile');
  const base = {
    install: baseInstall,
    profile: baseProfile,
    backend: path.join(baseInstall, 'node_modules/@deepseek-ai/dsh-permission-presets/lib/index.js'),
    client: path.join(baseInstall, 'node_modules/@deepseek-ai/dsh-client-ui-permission-presets/lib/client.js'),
    settings: path.join(baseInstall, 'node_modules/@deepseek-ai/dsh-settings/lib/index.js'),
    patch: path.join(baseProfile, 'cordis.patch.yml'),
    state: path.join(tempRoot, 'base-state.json'),
  };
  fs.mkdirSync(path.join(baseInstall, 'node_modules/@deepseek-ai'), { recursive: true });
  fs.writeFileSync(path.join(baseInstall, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: 'test' }));
  for (const [pkg, leaf] of [
    ['dsh-permission-presets', 'index.js'],
    ['dsh-client-ui-permission-presets', 'client.js'],
    ['dsh-settings', 'index.js'],
  ]) {
    const to = path.join(baseInstall, 'node_modules/@deepseek-ai', pkg);
    fs.mkdirSync(path.join(to, 'lib'), { recursive: true });
    fs.writeFileSync(path.join(to, 'package.json'), JSON.stringify({ name: `@deepseek-ai/${pkg}`, version: '0.4.0-alpha.2' }));
    fs.copyFileSync(path.join(fixtureRoot, pkg, 'lib', leaf), path.join(to, 'lib', leaf));
  }
  actualNative = {
    backend: fs.readFileSync(path.join(path.dirname(actualReq.resolve('@deepseek-ai/dsh-permission-presets/package.json')), 'lib/index.js'), 'utf8'),
    client: fs.readFileSync(path.join(path.dirname(actualReq.resolve('@deepseek-ai/dsh-client-ui-permission-presets/package.json')), 'lib/client.js'), 'utf8'),
    settings: fs.readFileSync(path.join(path.dirname(actualReq.resolve('@deepseek-ai/dsh-settings/package.json')), 'lib/index.js'), 'utf8'),
  };
  fs.mkdirSync(baseProfile, { recursive: true });
  fs.writeFileSync(path.join(baseProfile, 'package.json'), JSON.stringify({ name: 'test-profile', private: true }));
  fs.writeFileSync(base.patch, baseProfileText);
  linkDirectory(yamlDir, path.join(baseProfile, 'node_modules', 'yaml'));
  const undone = run(base, ['--undo', '--json']);
  assert.equal(undone.status, 0, undone.stderr || undone.stdout);
  pristine = {
    backend: fs.readFileSync(base.backend, 'utf8'),
    client: fs.readFileSync(base.client, 'utf8'),
    settings: fs.readFileSync(base.settings, 'utf8'),
  };
  for (const [kind, marker] of [['backend', 'auto-review-default:backend:v3'], ['client', 'auto-review-default:client:v3'], ['settings', 'auto-review-default:settings:v3']]) {
    assert.doesNotMatch(pristine[kind], new RegExp(marker));
  }
}

setupBaseline();

test('fresh apply patches install files only; profile stays byte-identical', () => {
  const f = createFixture();
  const profileBefore = fs.readFileSync(f.patch, 'utf8');
  const profileHash = hash(f.patch);
  const result = run(f, ['--json']);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(result.json.status, 'applied');
  assert.deepEqual(result.json.changed, ['backend', 'client', 'settings']);
  assert.equal(result.json.legacyAlias, false);
  assert.equal(result.json.preference, false);
  assert.equal(result.json.restartRequired, true);
  assert.match(fs.readFileSync(f.backend, 'utf8'), /auto-review-default:backend:v3/);
  assert.match(fs.readFileSync(f.client, 'utf8'), /auto-review-default:client:v3/);
  assert.match(fs.readFileSync(f.settings, 'utf8'), /auto-review-default:settings:v3/);
  assert.equal(fs.readFileSync(f.patch, 'utf8'), profileBefore);
  assert.equal(hash(f.patch), profileHash);
  assert.equal(permissionConfig(f.patch), null);
  assert.equal(fs.existsSync(f.state), false);
});

test('migrates v2 patches to the dsh- prefixed skill state path', () => {
  const f = createFixture();
  assert.equal(run(f, ['--json']).status, 0);
  const expected = {
    backend: fs.readFileSync(f.backend, 'utf8'),
    client: fs.readFileSync(f.client, 'utf8'),
    settings: fs.readFileSync(f.settings, 'utf8'),
  };
  const toV2 = (kind, text) => {
    let result = text.replace(`auto-review-default:${kind}:v3`, `auto-review-default:${kind}:v2`);
    if (kind !== 'client') {
      result = result.replace(
        '"skills", "dsh-auto-review-default", ".state.json"',
        '"skills", "auto-review-default", ".state.json"',
      );
    }
    return result;
  };
  fs.writeFileSync(f.backend, toV2('backend', expected.backend));
  fs.writeFileSync(f.client, toV2('client', expected.client));
  fs.writeFileSync(f.settings, toV2('settings', expected.settings));

  const migrated = run(f, ['--json']);
  assert.equal(migrated.status, 0, migrated.stderr || migrated.stdout);
  assert.equal(migrated.json.status, 'applied');
  assert.deepEqual(migrated.json.changed, ['backend', 'client', 'settings']);
  assert.equal(fs.readFileSync(f.backend, 'utf8'), expected.backend);
  assert.equal(fs.readFileSync(f.client, 'utf8'), expected.client);
  assert.equal(fs.readFileSync(f.settings, 'utf8'), expected.settings);
  assert.match(expected.backend, /"skills", "dsh-auto-review-default", "\.state\.json"/);
  assert.match(expected.settings, /"skills", "dsh-auto-review-default", "\.state\.json"/);
});

test('dry-run changes nothing', () => {
  const f = createFixture();
  const before = [hash(f.backend), hash(f.client), hash(f.settings), hash(f.patch)];
  const result = run(f, ['--dry-run', '--json']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.json.status, 'applied');
  assert.deepEqual(result.json.changed, ['backend', 'client', 'settings']);
  assert.deepEqual([hash(f.backend), hash(f.client), hash(f.settings), hash(f.patch)], before);
});

test('idempotent rerun, status, and undo', () => {
  const f = createFixture();
  assert.equal(run(f, ['--json']).status, 0);
  const afterApply = [hash(f.backend), hash(f.client), hash(f.settings), hash(f.patch)];
  const again = run(f, ['--json']);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(again.json.status, 'already-applied');
  assert.deepEqual(again.json.changed, []);
  assert.equal(again.json.restartRequired, false);
  assert.deepEqual([hash(f.backend), hash(f.client), hash(f.settings), hash(f.patch)], afterApply);

  const status = run(f, ['--status', '--json']);
  assert.equal(status.status, 0, status.stderr);
  assert.equal(status.json.status, 'applied');
  assert.equal(status.json.preference, false);

  const undone = run(f, ['--undo', '--json']);
  assert.equal(undone.status, 0, undone.stderr);
  assert.equal(undone.json.status, 'undone');
  assert.equal(undone.json.restartRequired, true);
  assert.equal(fs.readFileSync(f.backend, 'utf8'), pristine.backend);
  assert.equal(fs.readFileSync(f.client, 'utf8'), pristine.client);
  assert.equal(fs.readFileSync(f.settings, 'utf8'), pristine.settings);
  assert.equal(fs.readFileSync(f.patch, 'utf8'), baseProfileText);

  const clean = run(f, ['--undo', '--json']);
  assert.equal(clean.status, 0, clean.stderr);
  assert.equal(clean.json.status, 'already-clean');
});

test('legacy profile alias is removed and replaced default inherits native setting', () => {
  const f = createFixture();
  addLegacyAlias(f.patch, true);
  const result = run(f, ['--json']);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(result.json.status, 'applied');
  assert.equal(result.json.legacyAlias, true);
  assert.deepEqual(result.json.changed, ['backend', 'client', 'settings', 'profile']);
  assert.equal(permissionConfig(f.patch), null);
  assert.equal(fs.readFileSync(f.patch, 'utf8'), baseProfileText);
});

test('legacy cleanup preserves unrelated permission configuration', () => {
  const f = createFixture();
  editPermission(f.patch, () => ({
    defaultPreset: 'auto-review-default',
    presets: {
      'read-only': { sandbox: 'read-only', approval: 'ask' },
      'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
      'danger-full-access': { sandbox: 'danger-full-access', approval: 'never' },
      'auto-review-default': { sandbox: 'workspace-write', approval: 'ask', name: '自动审查（未生效，当前按工作区内修改）' },
      'team-safe': { sandbox: 'read-only', approval: 'ask', name: '团队只读' },
    },
    keepMe: 'yes',
  }));
  const result = run(f, ['--json']);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const config = permissionConfig(f.patch);
  assert.equal(config.defaultPreset, undefined);
  assert.equal(config.keepMe, 'yes');
  assert.deepEqual(config.presets['team-safe'], { sandbox: 'read-only', approval: 'ask', name: '团队只读' });
  assert.equal(config.presets['auto-review-default'], undefined);
  assert.deepEqual(config.presets['workspace-write'], { sandbox: 'workspace-write', approval: 'ask' });
});

test('upgrade overwrite plus rerun discards prior selection and leaves no residue', () => {
  const f = createFixture();
  assert.equal(run(f, ['--json']).status, 0);
  writePreference(f, true);
  const selected = run(f, ['--status', '--json']);
  assert.equal(selected.json.status, 'applied');
  assert.equal(selected.json.preference, true);

  // Simulate DSH upgrade: installed code returns to native; skill-owned state is inert.
  fs.writeFileSync(f.backend, pristine.backend);
  fs.writeFileSync(f.client, pristine.client);
  fs.writeFileSync(f.settings, pristine.settings);
  assert.doesNotMatch(pristine.backend, /DSH_AUTO_REVIEW_DEFAULT_STATE/);
  assert.doesNotMatch(pristine.settings, /DSH_AUTO_REVIEW_DEFAULT_STATE/);
  assert.equal(permissionConfig(f.patch), null);
  const afterUpgrade = run(f, ['--status', '--json']);
  assert.equal(afterUpgrade.status, 0, afterUpgrade.stderr);
  assert.equal(afterUpgrade.json.status, 'not-applied');
  assert.equal(afterUpgrade.json.native, false);
  assert.equal(afterUpgrade.json.preference, true);

  const rerun = run(f, ['--json']);
  assert.equal(rerun.status, 0, rerun.stderr || rerun.stdout);
  assert.equal(rerun.json.status, 'applied');
  assert.deepEqual(rerun.json.changed, ['backend', 'client', 'settings', 'preference']);
  assert.equal(fs.existsSync(f.state), false);
  assert.equal(permissionConfig(f.patch), null);
  assert.match(fs.readFileSync(f.backend, 'utf8'), /auto-review-default:backend:v3/);
});

test('rerun while already patched clears selection without rewriting code', () => {
  const f = createFixture();
  assert.equal(run(f, ['--json']).status, 0);
  writePreference(f, true);
  const before = [hash(f.backend), hash(f.client), hash(f.settings), hash(f.patch)];
  const rerun = run(f, ['--json']);
  assert.equal(rerun.status, 0, rerun.stderr);
  assert.equal(rerun.json.status, 'selection-cleared');
  assert.deepEqual(rerun.json.changed, ['preference']);
  assert.equal(rerun.json.restartRequired, false);
  assert.deepEqual([hash(f.backend), hash(f.client), hash(f.settings), hash(f.patch)], before);
  assert.equal(fs.existsSync(f.state), false);
});

test('unrecognized code shape fails before any write or cleanup', () => {
  const f = createFixture();
  addLegacyAlias(f.patch, true);
  writePreference(f, true);
  fs.writeFileSync(f.backend, pristine.backend.replace(
    'defaultOptions: Object.keys(this.presets).map((name) => this.optionOf(name)),',
    'defaultOptions: [],',
  ));
  const before = [hash(f.backend), hash(f.client), hash(f.settings), hash(f.patch), fs.existsSync(f.state)];
  const result = run(f, ['--json']);
  assert.equal(result.status, 1);
  assert.equal(result.json.ok, false);
  assert.match(result.json.error, /结构不匹配|结构不唯一/);
  assert.deepEqual([hash(f.backend), hash(f.client), hash(f.settings), hash(f.patch), fs.existsSync(f.state)], before);
  assert.equal(permissionConfig(f.patch).defaultPreset, 'auto-review-default');
});

test('repairs only a missing settings patch', () => {
  const f = createFixture();
  assert.equal(run(f, ['--json']).status, 0);
  const backendAfter = fs.readFileSync(f.backend, 'utf8');
  const clientAfter = fs.readFileSync(f.client, 'utf8');
  fs.writeFileSync(f.settings, pristine.settings);
  const result = run(f, ['--json']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.json.status, 'applied');
  assert.deepEqual(result.json.changed, ['settings']);
  assert.equal(fs.readFileSync(f.backend, 'utf8'), backendAfter);
  assert.equal(fs.readFileSync(f.client, 'utf8'), clientAfter);
  assert.match(fs.readFileSync(f.settings, 'utf8'), /auto-review-default:settings:v3/);
});

test('native support cleans skill artifacts without enabling native Auto review', () => {
  const f = createFixture();
  addLegacyAlias(f.patch, true);
  writePreference(f, true);
  const nativeBackend = pristine.backend
    .replace('defaultOptions: Object.keys(this.presets).map((name) => this.optionOf(name)),', 'defaultOptions: this.names.map((name) => this.optionOf(name)),')
    .replace(
      'if (!Object.hasOwn(this.presets, defaultPreset)) throw new Error(`permission: unknown default preset "${defaultPreset}"`);',
      'if (this.specOf(defaultPreset) === void 0) throw new Error(`permission: unknown default preset "${defaultPreset}"`);',
    );
  assert.notEqual(nativeBackend, pristine.backend);
  fs.writeFileSync(f.backend, nativeBackend);
  const before = hash(f.backend);
  const result = run(f, ['--json']);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(result.json.status, 'native-cleanup');
  assert.equal(result.json.native, true);
  assert.equal(fs.existsSync(f.state), false);
  assert.equal(permissionConfig(f.patch), null);
  assert.equal(hash(f.backend), before);
  const again = run(f, ['--json']);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(again.json.status, 'native');
  assert.deepEqual(again.json.changed, []);
});

test('DSH 0.4.1-alpha.1 native default-Auto support is recognized and retires the skill', {
  skip: !(actualNative.backend.includes('defaultOptions: options,') && actualNative.backend.includes('this.specOf(defaultPreset)')),
}, () => {
  const f = createFixture();
  fs.writeFileSync(f.backend, actualNative.backend);
  fs.writeFileSync(f.client, actualNative.client);
  fs.writeFileSync(f.settings, actualNative.settings);
  writePreference(f, true);
  const before = [hash(f.backend), hash(f.client), hash(f.settings), hash(f.patch)];
  const result = run(f, ['--json']);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(result.json.native, true);
  assert.equal(result.json.status, 'native-cleanup');
  assert.deepEqual(result.json.changed, ['preference']);
  assert.equal(fs.existsSync(f.state), false);
  assert.deepEqual([hash(f.backend), hash(f.client), hash(f.settings), hash(f.patch)], before);
  const again = run(f, ['--json']);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(again.json.status, 'native');
  assert.deepEqual(again.json.changed, []);
});

test('settings interceptor stores Auto preference outside the profile', async () => {
  const f = createFixture();
  assert.equal(run(f, ['--json']).status, 0);
  linkDependencies(f.install, ['yaml', '@deepseek-ai/cordis', '@deepseek-ai/cordis-plugin-loader', '@deepseek-ai/schemastery', '@deepseek-ai/cosmokit']);
  process.env[STATE_ENV] = f.state;
  const { SettingsForms } = await import(`${pathToFileURL(f.settings).href}?fixture=${fixtureCounter}`);
  const proto = SettingsForms.prototype;

  function fake(revision, names = ['read-only', 'workspace-write', 'danger-full-access', 'auto']) {
    const calls = [];
    const events = [];
    const value = Object.create(proto);
    value.revisions = new Map([['permission', { ns: 'permission', raw: 'same', revision }]]);
    value.describe = () => [{ ns: 'permission', revision }];
    value.write = async (...args) => { calls.push(args); };
    value.ownerContext = {
      get: (name) => name === 'permissionPresets' ? { names } : undefined,
      emit: (...args) => events.push(args),
    };
    return { value, calls, events };
  }

  const selectAuto = fake(3);
  await proto.mutate.call(selectAuto.value, 'permission', [{ op: 'set', path: ['defaultPreset'], value: 'auto' }], 3);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.state, 'utf8')), { version: 1, selection: 'auto' });
  assert.equal(selectAuto.calls.length, 0, 'selecting auto must not reach native profile persistence');
  assert.equal(selectAuto.value.revisions.get('permission').revision, 4);
  assert.deepEqual(selectAuto.events.at(-1), ['settings/document-updated', 'permission', 4]);

  const leaveAuto = fake(4);
  await proto.mutate.call(leaveAuto.value, 'permission', [{ op: 'set', path: ['defaultPreset'], value: 'workspace-write' }], 4);
  assert.equal(fs.existsSync(f.state), false);
  assert.equal(leaveAuto.calls.length, 1, 'leaving auto persists the chosen native preset');
  assert.equal(leaveAuto.calls[0][0], 'permission');
  assert.equal(leaveAuto.calls[0][2], 5, 'native write receives the bumped revision');
  assert.equal(leaveAuto.value.revisions.get('permission').revision, 5);

  writePreference(f, false);
  const wrongRevision = fake(10);
  await assert.rejects(
    proto.mutate.call(wrongRevision.value, 'permission', [{ op: 'set', path: ['defaultPreset'], value: 'auto' }], 9),
    /settings|revision|conflict/i,
  );
  assert.equal(fs.existsSync(f.state), false);
  assert.equal(wrongRevision.calls.length, 0);

  const unavailable = fake(11, ['read-only', 'workspace-write', 'danger-full-access']);
  await assert.rejects(
    proto.mutate.call(unavailable.value, 'permission', [{ op: 'set', path: ['defaultPreset'], value: 'auto' }], 11),
    /not available/i,
  );
  assert.equal(fs.existsSync(f.state), false);
  assert.equal(unavailable.calls.length, 0);
});

test('settings describe overlays Auto only while the preference and backend are live', async () => {
  const f = createFixture();
  assert.equal(run(f, ['--json']).status, 0);
  linkDependencies(f.install, ['yaml', '@deepseek-ai/cordis', '@deepseek-ai/cordis-plugin-loader', '@deepseek-ai/schemastery', '@deepseek-ai/cosmokit']);
  process.env[STATE_ENV] = f.state;
  const { SettingsForms } = await import(`${pathToFileURL(f.settings).href}?describe=${fixtureCounter}`);
  const z = actualReq('@deepseek-ai/schemastery');
  const schema = z.object({ presets: z.any(), defaultPreset: z.string().volatile() });
  const entry = {
    id: 'permission',
    options: { id: 'permission', config: { defaultPreset: 'workspace-write' } },
    fiber: {
      uid: 1,
      state: 2,
      runtime: { Config: schema },
      effectiveConfig: { defaultPreset: 'workspace-write' },
      ctx: { fiber: {} },
    },
  };
  let backendDefault = 'workspace-write';
  const events = [];
  const fake = Object.create(SettingsForms.prototype);
  fake.ownerContext = {
    configEditor: { configuration: () => [{ entry, inherited: { defaultPreset: 'workspace-write' }, override: {} }] },
    get: (name) => name === 'permissionPresets' ? { defaultPreset: backendDefault } : undefined,
    emit: (...args) => events.push(args),
  };
  fake.presentations = new Map();
  fake.revisions = new Map();

  writePreference(f, false);
  let described = SettingsForms.prototype.describe.call(fake, { redactSecrets: true });
  assert.equal(described[0].value.defaultPreset, 'workspace-write');

  writePreference(f, true);
  backendDefault = 'auto';
  described = SettingsForms.prototype.describe.call(fake, { redactSecrets: true });
  assert.equal(described[0].value.defaultPreset, 'auto');

  backendDefault = 'workspace-write';
  described = SettingsForms.prototype.describe.call(fake, { redactSecrets: true });
  assert.equal(described[0].value.defaultPreset, 'workspace-write');
  assert.equal(described[0].user.defaultPreset, undefined);
});

test('patched permission backend reads the preference only while patches are live', async () => {
  const f = createFixture();
  assert.equal(run(f, ['--json']).status, 0);
  linkDependencies(f.install, ['@deepseek-ai/cordis', '@deepseek-ai/dsh-brand', '@deepseek-ai/schemastery', 'zod', '@deepseek-ai/dsh-typert-protocol', '@deepseek-ai/dsh-sandbox-policy', '@deepseek-ai/dsh-user-approval']);
  process.env[STATE_ENV] = f.state;
  const { PermissionPresetService } = await import(`${pathToFileURL(f.backend).href}?fixture=${fixtureCounter}`);
  const presets = {
    'read-only': { sandbox: 'read-only', approval: 'ask' },
    'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
    'danger-full-access': { sandbox: 'danger-full-access', approval: 'never' },
  };
  function service(auto, defaultPreset = 'workspace-write') {
    const ctx = {
      reflect: { provide() {} },
      inject() {},
      shell: { sandboxMode: 'workspace-write' },
      approval: { config: { policy: 'never' } },
    };
    const config = { presets, defaultPreset: { get: () => defaultPreset } };
    const value = new PermissionPresetService(ctx, config);
    value.autoAdmit = auto ? () => {} : undefined;
    return value;
  }
  function emptyState() {
    return { preset: null, sandbox: null, approval: null, seeded: false };
  }
  function session() {
    return { events: [], append(type, data) { this.events.push([type, data]); } };
  }

  writePreference(f, false);
  const native = service(true);
  assert.equal(native.defaultSettings().defaultPreset, 'workspace-write');
  assert.equal(native.catalog().defaultPreset, 'workspace-write');
  assert.ok(native.catalog().defaultOptions.some((option) => option.value === 'auto'));

  writePreference(f, true);
  const chosen = service(true);
  assert.equal(chosen.defaultSettings().defaultPreset, 'auto');
  assert.equal(chosen.catalog().defaultPreset, 'auto');
  let admitted = 0;
  chosen.autoAdmit = () => { admitted += 1; };
  chosen.permissionState = () => emptyState();
  const freshSession = session();
  chosen.pinInitialPermission(freshSession);
  assert.equal(admitted, 1);
  assert.deepEqual(freshSession.events, [
    ['permission/preset', { preset: 'auto' }],
    ['sandbox/mode', { mode: 'danger-full-access' }],
    ['approval/policy', { policy: 'ask' }],
  ]);

  const withoutIntegration = service(false);
  assert.equal(withoutIntegration.defaultSettings().defaultPreset, 'workspace-write');
  assert.equal(withoutIntegration.catalog().defaultOptions.some((option) => option.value === 'auto'), false);
  assert.equal(withoutIntegration.catalog().options.some((option) => option.value === 'auto'), false);
  const fallbackSession = session();
  withoutIntegration.permissionState = () => emptyState();
  withoutIntegration.pinInitialPermission(fallbackSession);
  assert.deepEqual(fallbackSession.events, [
    ['permission/preset', { preset: 'workspace-write' }],
    ['sandbox/mode', { mode: 'workspace-write' }],
    ['approval/policy', { policy: 'ask' }],
  ]);

  fs.writeFileSync(f.backend, pristine.backend);
  assert.doesNotMatch(pristine.backend, /DSH_AUTO_REVIEW_DEFAULT_STATE|autoReviewDefaultSelected|auto-review-default:backend:v3/);
  assert.equal(fs.existsSync(f.state), true, 'upgrade leaves only inert skill-owned state');
});
