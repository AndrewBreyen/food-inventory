import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chooseScannerModeFromDialog } from '../src/scan-commands.js';

const reactStub = `
let active;
function sameDeps(a, b) {
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
}
export const __runtime = {
  create() {
    const hooks = [];
    let index = 0;
    const instance = {
      useRef(initial) {
        const slot = index++;
        if (!(slot in hooks)) hooks[slot] = { current: initial };
        return hooks[slot];
      },
      useCallback(fn, deps) {
        const slot = index++;
        const previous = hooks[slot];
        if (!previous || !sameDeps(previous.deps, deps)) hooks[slot] = { fn, deps };
        return hooks[slot].fn;
      },
      useEffect(fn, deps) {
        const slot = index++;
        const previous = hooks[slot];
        if (!previous || !sameDeps(previous.deps, deps)) {
          if (previous?.cleanup) previous.cleanup();
          hooks[slot] = { fn, deps, cleanup: undefined, pending: true };
        }
      },
      render(component, props) {
        const previous = active;
        active = instance;
        index = 0;
        try { return component(props); } finally { active = previous; }
      },
      flushEffects() {
        for (const slot of hooks) {
          if (slot?.pending) {
            slot.pending = false;
            slot.cleanup = slot.fn();
          }
        }
      },
      unmount() {
        for (const slot of hooks) {
          if (slot?.cleanup) {
            const cleanup = slot.cleanup;
            slot.cleanup = undefined;
            cleanup();
          }
        }
      },
    };
    return instance;
  },
};
export function useRef(initial) { return active.useRef(initial); }
export function useCallback(fn, deps) { return active.useCallback(fn, deps); }
export function useEffect(fn, deps) { active.useEffect(fn, deps); }
export const Fragment = Symbol('Fragment');
`;

const jsxStub = `
export function jsx(type, props, key) { return { type, props, key }; }
export const jsxs = jsx;
export const Fragment = Symbol('Fragment');
`;

const capacitorStub = `
export const __capacitorState = {
  platform: 'android',
  native: true,
  calls: [],
  addListener(event, handler) {
    return new Promise(resolve => __capacitorState.calls.push({ event, handler, resolve }));
  },
};
export const Capacitor = {
  getPlatform: () => __capacitorState.platform,
  isNativePlatform: () => __capacitorState.native,
};
export function registerPlugin() {
  return { addListener: (event, handler) => __capacitorState.addListener(event, handler) };
}
`;

const apiStub = `
export const cloudAuth = true;
export const __apiState = { calls: [], handler: null };
export async function api(path, options) {
  __apiState.calls.push({ path, options });
  if (__apiState.handler) return __apiState.handler(path, options);
  return {};
}
`;

const feedbackStub = `
export const __feedbackState = { calls: [] };
export function scanFeedback(ok = true) { __feedbackState.calls.push(ok); }
`;

const stubs = {
  react: reactStub,
  jsx: jsxStub,
  capacitor: capacitorStub,
  api: apiStub,
  feedback: feedbackStub,
};

const entry = `
export { useScanAction } from './src/hooks/useScanAction.js';
export { useHardwareScanner } from './src/hooks/useHardwareScanner.js';
export { ScannerModeDialog } from './src/components/ScannerModeDialog.jsx';
export { __runtime } from 'test:react';
export { __apiState } from 'test:api';
export { __feedbackState } from 'test:feedback';
export { __capacitorState } from 'test:capacitor';
`;

let loaded;

async function load() {
  if (loaded) return loaded;
  const plugin = {
    name: 'stub-test-modules',
    setup(context) {
      const stub = path => ({ path, namespace: 'stub' });
      context.onResolve({ filter: /^(react|test:react)$/ }, () => stub('react'));
      context.onResolve({ filter: /^react\/jsx-runtime$/ }, () => stub('jsx'));
      context.onResolve({ filter: /^(@capacitor\/core|test:capacitor)$/ }, () => stub('capacitor'));
      context.onResolve({ filter: /^(test:api|.*services\/api\.js)$/ }, () => stub('api'));
      context.onResolve({ filter: /^(test:feedback|.*\/feedback\.js)$/ }, () => stub('feedback'));
      context.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({ contents: stubs[args.path], loader: 'js' }));
    },
  };
  const result = await build({
    stdin: { contents: entry, resolveDir: process.cwd(), loader: 'js' },
    bundle: true, write: false, format: 'esm', platform: 'node', jsx: 'automatic', logLevel: 'silent',
    plugins: [plugin],
  });
  const code = result.outputFiles[0].text;
  loaded = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
  return loaded;
}

function walk(node, visit) {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit);
    return;
  }
  if (!node || typeof node !== 'object') return;
  visit(node);
  walk(node.props?.children, visit);
}

function findNode(tree, predicate) {
  let found = null;
  walk(tree, node => { if (!found && predicate(node)) found = node; });
  return found;
}

function clickButton(tree, text) {
  const button = findNode(tree, node => node.type === 'button' && node.props?.children === text);
  assert.ok(button, `missing button ${text}`);
  button.props.onClick();
}

function clickLabeledButton(tree, label) {
  const button = findNode(tree, node => node.type === 'button' && node.props?.['aria-label'] === label);
  assert.ok(button, `missing button ${label}`);
  button.props.onClick();
}

function useHook(runtime, hook, props) {
  const instance = runtime.create();
  const result = instance.render(hook, props);
  return { instance, result };
}

test('mode labels run the mode command and do not send a scan request', async () => {
  const { useScanAction, __runtime, __apiState, __feedbackState } = await load();
  const commands = [];
  __apiState.calls = [];
  __feedbackState.calls = [];
  const { result } = useHook(__runtime, useScanAction, {
    refresh: async () => {}, applyAudit() {}, auditIdRef: { current: 'audit-1' },
    remember() {}, hasResolved: () => false, openExpirationRequest() {},
    announce() {}, setError() {}, setDialog() {}, onScanFailed() {},
    onModeCommand: async command => { commands.push(command); },
  });

  result.scan('PANTRY-MODE-FREEZER', 'add', 'Fridge');
  await result.scanQueue.current;
  result.scan('  pantry-mode-remove\n', 'add', 'Fridge');
  await result.scanQueue.current;

  assert.deepEqual(commands, [{ mode: 'add', location: 'Freezer' }, { mode: 'remove' }]);
  assert.equal(__apiState.calls.length, 0);
  assert.deepEqual(__feedbackState.calls, []);
});

test('a failed mode label shows an error and gives failure feedback', async () => {
  const { useScanAction, __runtime, __feedbackState } = await load();
  const errors = [];
  __feedbackState.calls = [];
  const { result } = useHook(__runtime, useScanAction, {
    refresh: async () => {}, applyAudit() {}, auditIdRef: { current: 'audit-1' },
    remember() {}, hasResolved: () => false, openExpirationRequest() {},
    announce() {}, setError: message => errors.push(message), setDialog() {}, onScanFailed() {},
    onModeCommand: async () => { throw new Error('mode offline'); },
  });

  result.scan('PANTRY-MODE-AUDIT', 'add', 'Fridge');
  await result.scanQueue.current;

  assert.deepEqual(errors, ['Scan PANTRY-MODE-AUDIT: mode offline']);
  assert.deepEqual(__feedbackState.calls, [false]);
});

test('mode dialog clicks save the chosen mode and close the dialog', async () => {
  const { ScannerModeDialog, __runtime } = await load();
  const choices = [];
  let closed = 0;
  const { instance, result } = useHook(__runtime, ScannerModeDialog, {
    action: 'add', destination: 'Fridge', locations: ['Fridge', 'Freezer', 'Cabinets'], busy: false,
    onChoose: (mode, location) => chooseScannerModeFromDialog({
      mode, location,
      chooseScanMode: (chosenMode, chosenLocation) => choices.push([chosenMode, chosenLocation]),
      closeDialog: () => { closed += 1; },
    }),
    onClose() {},
  });

  clickButton(result, 'Freezer');
  clickButton(result, '− Remove');
  clickButton(result, 'Audit');
  clickButton(result, 'Expiration');

  assert.deepEqual(choices, [
    ['add', 'Freezer'], ['remove', undefined], ['audit', undefined], ['expiration', undefined],
  ]);
  assert.equal(closed, 4);
  instance.unmount();
});

test('mode dialog close, escape, and backdrop clicks close it but an inside click does not', async () => {
  const { ScannerModeDialog, __runtime } = await load();
  let closes = 0;
  let opened = 0;
  let nativeCloses = 0;
  const { instance, result } = useHook(__runtime, ScannerModeDialog, {
    action: 'add', destination: 'Freezer', locations: ['Fridge', 'Freezer', 'Cabinets'], busy: false,
    onChoose() {}, onClose: () => { closes += 1; },
  });
  const dialog = findNode(result, node => node.type === 'dialog');
  dialog.props.ref.current = {
    showModal() { opened += 1; },
    close() { nativeCloses += 1; },
  };
  instance.flushEffects();
  assert.equal(opened, 1);

  clickLabeledButton(result, 'Close scanner mode');
  let prevented = false;
  dialog.props.onCancel({ preventDefault() { prevented = true; } });
  const box = { left: 100, right: 400, top: 50, bottom: 300 };
  const target = { getBoundingClientRect: () => box };
  dialog.props.onClick({ target, currentTarget: target, clientX: 20, clientY: 20 });
  dialog.props.onClick({ target: {}, currentTarget: target, clientX: 200, clientY: 150 });

  assert.equal(prevented, true);
  assert.equal(closes, 3);
  instance.unmount();
  assert.equal(nativeCloses, 1);
});

test('mode dialog ignores clicks while a mode change is busy', async () => {
  const { ScannerModeDialog, __runtime } = await load();
  const choices = [];
  const { result } = useHook(__runtime, ScannerModeDialog, {
    action: 'remove', destination: undefined, locations: ['Fridge', 'Freezer', 'Cabinets'], busy: true,
    onChoose: (mode, location) => choices.push([mode, location]), onClose() {},
  });
  const buttons = [];
  walk(result, node => { if (node.type === 'button') buttons.push(node); });
  assert.ok(buttons.length > 0);
  for (const button of buttons) {
    button.props.onClick();
    if (button.props['aria-label'] !== 'Close scanner mode') assert.equal(button.props.disabled, true);
  }
  assert.deepEqual(choices, []);
});

test('hardware scanner removes its listener on unmount and stops reporting scans', async () => {
  const { useHardwareScanner, __runtime, __capacitorState } = await load();
  __capacitorState.platform = 'android';
  __capacitorState.native = true;
  __capacitorState.calls = [];
  const scans = [];
  const { instance } = useHook(__runtime, useHardwareScanner, { onScan: code => scans.push(code) });
  instance.flushEffects();

  assert.equal(__capacitorState.calls.length, 1);
  assert.equal(__capacitorState.calls[0].event, 'scan');
  let removed = 0;
  __capacitorState.calls[0].resolve({ remove() { removed += 1; } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(removed, 0);

  __capacitorState.calls[0].handler({ barcode: ' 852789008087 ' });
  assert.deepEqual(scans, ['852789008087']);

  instance.unmount();
  assert.equal(removed, 1);
  __capacitorState.calls[0].handler({ barcode: '999' });
  assert.deepEqual(scans, ['852789008087']);
});

test('hardware scanner removes a listener that resolves after unmount', async () => {
  const { useHardwareScanner, __runtime, __capacitorState } = await load();
  __capacitorState.platform = 'android';
  __capacitorState.native = true;
  __capacitorState.calls = [];
  const scans = [];
  const { instance } = useHook(__runtime, useHardwareScanner, { onScan: code => scans.push(code) });
  instance.flushEffects();
  instance.unmount();

  let removed = 0;
  __capacitorState.calls[0].resolve({ remove() { removed += 1; } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(removed, 1);
  __capacitorState.calls[0].handler({ barcode: '123456' });
  assert.deepEqual(scans, []);
});

test('hardware scanner does not register a listener outside the Android app', async () => {
  const { useHardwareScanner, __runtime, __capacitorState } = await load();
  __capacitorState.platform = 'web';
  __capacitorState.native = false;
  __capacitorState.calls = [];
  const { instance } = useHook(__runtime, useHardwareScanner, { onScan() {} });
  instance.flushEffects();
  assert.equal(__capacitorState.calls.length, 0);
});
