import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { access, chmod, copyFile, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));

const fakeAdb = `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
const dir = process.env.FAKE_STATE_DIR;
const stateFile = path.join(dir, 'state.json');
const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
fs.appendFileSync(path.join(dir, 'adb.log'), JSON.stringify(args) + '\\n');
const save = () => fs.writeFileSync(stateFile, JSON.stringify(state));

if (args[0] === 'devices') {
  console.log('List of devices attached');
  for (const device of state.devices || []) console.log(device.serial + '\\t' + device.state);
} else if (args[0] === 'connect') {
  const endpoint = args[1];
  if ((state.connections || {})[endpoint] === false) {
    console.log("failed to connect to '" + endpoint + "'");
    process.exit(1);
  }
  state.devices = (state.devices || []).filter(device => device.serial !== endpoint);
  state.devices.push({ serial: endpoint, state: 'device' });
  save();
  console.log('connected to ' + endpoint);
} else if (args[0] === '-s' && args[2] === 'shell' && args[3] === 'getprop' && args[4] === 'ro.serialno') {
  const serial = args[1];
  const value = Object.prototype.hasOwnProperty.call(state.hardwareSerials || {}, serial)
    ? state.hardwareSerials[serial]
    : (serial.includes(':') ? '' : serial);
  if (value) console.log(value);
} else if (args[0] === 'mdns' && args[1] === 'services') {
  console.log('List of discovered mdns services');
  if (state.mdns) console.log(state.mdns);
} else if (args[2] === 'install') {
  const serial = args[1];
  if (state.failInstallOnce) {
    state.failInstallOnce = false;
    if (state.dropAfterInstallFailure) {
      state.devices = (state.devices || []).filter(device => device.serial !== serial);
    }
    save();
    console.error('error: closed');
    process.exit(1);
  }
  console.log('Success');
} else {
  console.error('unexpected adb args: ' + args.join(' '));
  process.exit(2);
}
`;

const fakeNpm = `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
fs.appendFileSync(path.join(process.env.FAKE_STATE_DIR, 'npm.log'), JSON.stringify(args) + '\\n');
if (args[0] === 'ci') {
  fs.mkdirSync(path.join(process.cwd(), 'node_modules'), { recursive: true });
  fs.writeFileSync(path.join(process.cwd(), 'node_modules', '.package-lock.json'), '{}');
} else if (args[0] === 'run' && args[1] === 'android:build') {
  const apkDir = path.join(process.cwd(), 'android', 'app', 'build', 'outputs', 'apk', 'debug');
  fs.mkdirSync(apkDir, { recursive: true });
  fs.writeFileSync(path.join(apkDir, 'app-debug.apk'), 'apk');
}
`;

async function setup(t, { state = {}, envFile, missingDependencies = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'android-install-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bin = join(root, '.bin');
  const stateDir = join(root, '.fake-state');
  await mkdir(bin);
  await mkdir(stateDir);
  await mkdir(join(root, 'android', 'app'), { recursive: true });
  const script = join(root, 'android-build-install.sh');
  await copyFile(join(projectRoot, 'android-build-install.sh'), script);
  await chmod(script, 0o755);
  await writeFile(join(bin, 'adb'), fakeAdb, { mode: 0o755 });
  await writeFile(join(bin, 'npm'), fakeNpm, { mode: 0o755 });
  await writeFile(join(root, 'package.json'), '{}');
  await writeFile(join(root, 'package-lock.json'), '{}');
  if (!missingDependencies) {
    await mkdir(join(root, 'node_modules'), { recursive: true });
    await writeFile(join(root, 'node_modules', '.package-lock.json'), '{}');
    const future = new Date(Date.now() + 10_000);
    await utimes(join(root, 'node_modules', '.package-lock.json'), future, future);
  }
  if (envFile !== undefined) await writeFile(join(root, '.env.android.local'), envFile);
  await writeFile(join(stateDir, 'state.json'), JSON.stringify({
    devices: [], mdns: '', hardwareSerials: {}, connections: {}, ...state,
  }));
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    FAKE_STATE_DIR: stateDir,
    HOME: join(root, 'home'),
    ANDROID_CONNECT_WAIT_SECONDS: '0',
  };
  delete env.ANDROID_DEVICE_ID;
  delete env.ANDROID_DEVICE_ADDRESS;
  delete env.ANDROID_HOME;
  delete env.ANDROID_SDK_ROOT;

  async function log(name) {
    try {
      return (await readFile(join(stateDir, name), 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    } catch {
      return [];
    }
  }
  return {
    root,
    run: (args = [], extraEnv = {}) => spawnSync('bash', [script, ...args], {
      cwd: root, env: { ...env, ...extraEnv }, encoding: 'utf8',
    }),
    adbCalls: () => log('adb.log'),
    npmCalls: () => log('npm.log'),
    readEnv: () => readFile(join(root, '.env.android.local'), 'utf8'),
    hasEnv: async () => {
      try { await access(join(root, '.env.android.local')); return true; } catch { return false; }
    },
  };
}

const wirelessMdns = [
  'adb-R5CT123ABC-xYz12a\t_adb-tls-connect._tcp.\t192.168.1.20:41237',
  'adb-R5CT123ABC-QXjCrW\t_adb-tls-pairing._tcp\t192.168.1.20:33861',
].join('\n');

test('the Android install script prints usage for --help', async t => {
  const project = await setup(t);
  const result = project.run(['--help']);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Usage:/);
  assert.match(result.stdout, /ANDROID_DEVICE_ID/);
  assert.deepEqual(await project.npmCalls(), []);
});

test('the Android install script installs on one USB phone and remembers its serial', async t => {
  const project = await setup(t, { state: { devices: [{ serial: 'R5CT123ABC', state: 'device' }] } });
  const result = project.run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Installed on R5CT123ABC\./);
  assert.match(result.stdout, /Remembered R5CT123ABC in \.env\.android\.local\./);
  assert.equal(await project.readEnv(), 'ANDROID_DEVICE_ID=R5CT123ABC\n');
  assert.deepEqual(await project.npmCalls(), [['run', 'android:build']]);
  assert.deepEqual(await project.adbCalls(), [
    ['devices'],
    ['-s', 'R5CT123ABC', 'shell', 'getprop', 'ro.serialno'],
    ['-s', 'R5CT123ABC', 'install', '-r', 'android/app/build/outputs/apk/debug/app-debug.apk'],
  ]);
});

test('the Android install script finds a wireless phone through mDNS and remembers its serial', async t => {
  const project = await setup(t, {
    state: { mdns: wirelessMdns, hardwareSerials: { '192.168.1.20:41237': 'R5CT123ABC' } },
  });
  const result = project.run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Installed on 192\.168\.1\.20:41237\./);
  assert.equal(await project.readEnv(), 'ANDROID_DEVICE_ID=R5CT123ABC\n');
  const calls = await project.adbCalls();
  assert.ok(calls.some(call => JSON.stringify(call) === JSON.stringify(['connect', '192.168.1.20:41237'])));
  assert.ok(calls.some(call => JSON.stringify(call) === JSON.stringify([
    '-s', '192.168.1.20:41237', 'install', '-r', 'android/app/build/outputs/apk/debug/app-debug.apk',
  ])));
});

test('the Android install script uses a remembered serial to choose one of several wireless phones', async t => {
  const mdns = [
    'adb-OTHER999-aaa111\t_adb-tls-connect._tcp\t192.168.1.21:40001',
    'adb-R5CT123ABC-bbb222\t_adb-tls-connect._tcp\t192.168.1.20:41237',
  ].join('\n');
  const project = await setup(t, {
    envFile: 'ANDROID_DEVICE_ID=R5CT123ABC\n',
    state: {
      mdns,
      hardwareSerials: {
        '192.168.1.21:40001': 'OTHER999',
        '192.168.1.20:41237': 'R5CT123ABC',
      },
    },
  });
  const result = project.run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(await project.readEnv(), 'ANDROID_DEVICE_ID=R5CT123ABC\n');
  const calls = await project.adbCalls();
  assert.ok(calls.some(call => JSON.stringify(call) === JSON.stringify(['connect', '192.168.1.20:41237'])));
  assert.ok(!calls.some(call => JSON.stringify(call) === JSON.stringify(['connect', '192.168.1.21:40001'])));
  assert.ok(calls.some(call => JSON.stringify(call) === JSON.stringify([
    '-s', '192.168.1.20:41237', 'install', '-r', 'android/app/build/outputs/apk/debug/app-debug.apk',
  ])));
});

test('the Android install script selects a connected phone by its remembered serial', async t => {
  const project = await setup(t, {
    envFile: 'ANDROID_DEVICE_ID=R5CT123ABC\n',
    state: {
      devices: [
        { serial: 'OTHER999', state: 'device' },
        { serial: '192.168.1.20:41237', state: 'device' },
      ],
      hardwareSerials: { OTHER999: 'OTHER999', '192.168.1.20:41237': 'R5CT123ABC' },
    },
  });
  const result = project.run();
  assert.equal(result.status, 0, result.stderr);
  const calls = await project.adbCalls();
  assert.ok(calls.some(call => JSON.stringify(call) === JSON.stringify([
    '-s', '192.168.1.20:41237', 'install', '-r', 'android/app/build/outputs/apk/debug/app-debug.apk',
  ])));
});

test('the Android install script asks for ANDROID_DEVICE_ID when several phones are connected', async t => {
  const project = await setup(t, {
    state: {
      devices: [
        { serial: 'R5CT123ABC', state: 'device' },
        { serial: 'OTHER999', state: 'device' },
      ],
    },
  });
  const result = project.run();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /More than one Android phone is connected/);
  assert.match(result.stderr, /ANDROID_DEVICE_ID/);
  assert.match(result.stderr, /R5CT123ABC/);
  assert.ok(!(await project.adbCalls()).some(call => call[2] === 'install'));
});

test('the Android install script asks for ANDROID_DEVICE_ID when several wireless phones are available', async t => {
  const mdns = [
    'adb-R5CT123ABC-aaa111\t_adb-tls-connect._tcp\t192.168.1.20:41237',
    'adb-OTHER999-bbb222\t_adb-tls-connect._tcp\t192.168.1.21:40001',
  ].join('\n');
  const project = await setup(t, { state: { mdns } });
  const result = project.run();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /More than one phone has Wireless debugging on/);
  assert.match(result.stderr, /R5CT123ABC/);
  assert.match(result.stderr, /OTHER999/);
  assert.ok(!(await project.adbCalls()).some(call => call[0] === 'connect'));
});

test('the Android install script explains how to pair or fix an unavailable phone', async t => {
  const project = await setup(t, {
    state: {
      devices: [{ serial: 'R5CT123ABC', state: 'unauthorized' }],
      mdns: 'adb-R5CT123ABC-QXjCrW\t_adb-tls-pairing._tcp\t192.168.1.20:33861',
    },
  });
  const result = project.run();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /No Android phone was found/);
  assert.match(result.stderr, /pairing code/);
  assert.match(result.stderr, /adb pair/);
  assert.match(result.stderr, /R5CT123ABC \(unauthorized\)/);
  assert.ok(!(await project.adbCalls()).some(call => call[0] === 'connect'));
});

test('the Android install script connects to an explicit IP:PORT without saving it', async t => {
  const project = await setup(t, {
    state: { hardwareSerials: { '192.168.1.50:37000': 'R5CT123ABC' } },
  });
  const result = project.run(['192.168.1.50:37000']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(await project.hasEnv(), false);
  const calls = await project.adbCalls();
  assert.ok(calls.some(call => JSON.stringify(call) === JSON.stringify(['connect', '192.168.1.50:37000'])));
  assert.ok(calls.some(call => JSON.stringify(call) === JSON.stringify([
    '-s', '192.168.1.50:37000', 'install', '-r', 'android/app/build/outputs/apk/debug/app-debug.apk',
  ])));
});

test('the Android install script retries once after reconnecting when install fails', async t => {
  const project = await setup(t, {
    state: {
      mdns: wirelessMdns,
      hardwareSerials: { '192.168.1.20:41237': 'R5CT123ABC' },
      failInstallOnce: true,
      dropAfterInstallFailure: true,
    },
  });
  const result = project.run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /Install failed\. Reconnecting and retrying once\.\.\./);
  assert.match(result.stdout, /Installed on 192\.168\.1\.20:41237\./);
  const calls = await project.adbCalls();
  assert.equal(calls.filter(call => call[0] === 'connect').length, 2);
  assert.equal(calls.filter(call => call[2] === 'install').length, 2);
});

test('the Android install script runs npm ci when dependencies are missing', async t => {
  const project = await setup(t, {
    missingDependencies: true,
    state: { devices: [{ serial: 'R5CT123ABC', state: 'device' }] },
  });
  const result = project.run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(await project.npmCalls(), [['ci'], ['run', 'android:build']]);
});
