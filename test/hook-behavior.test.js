import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

const reactStub = `
let active;
const sameDeps = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
export function __createRuntime() {
  const slots = [];
  let index = 0;
  const runtime = {
    useState(initial) {
      const slot = index++;
      if (!(slot in slots)) slots[slot] = { value: typeof initial === 'function' ? initial() : initial };
      return [slots[slot].value, value => {
        slots[slot].value = typeof value === 'function' ? value(slots[slot].value) : value;
      }];
    },
    useRef(initial) {
      const slot = index++;
      if (!(slot in slots)) slots[slot] = { current: initial };
      return slots[slot];
    },
    useCallback(fn, deps) {
      const slot = index++;
      if (!slots[slot] || !sameDeps(slots[slot].deps, deps)) slots[slot] = { fn, deps };
      return slots[slot].fn;
    },
    useEffect(fn, deps) {
      const slot = index++;
      const previous = slots[slot];
      if (previous && sameDeps(previous.deps, deps)) return;
      previous?.cleanup?.();
      slots[slot] = { fn, deps, pending: true };
    },
    render(hook, props) {
      const previous = active;
      active = runtime;
      index = 0;
      try { return hook(props); } finally { active = previous; }
    },
    flushEffects() {
      for (const slot of slots) {
        if (slot?.pending) {
          slot.pending = false;
          slot.cleanup = slot.fn();
        }
      }
    },
    unmount() {
      for (const slot of slots) {
        slot?.cleanup?.();
        if (slot) slot.cleanup = undefined;
      }
    },
  };
  return runtime;
}
export function useRef(initial) { return active.useRef(initial); }
export function useState(initial) { return active.useState(initial); }
export function useCallback(fn, deps) { return active.useCallback(fn, deps); }
export function useEffect(fn, deps) { active.useEffect(fn, deps); }
export default { useRef, useState, useCallback, useEffect };
`;

const jsxStub = `
export function jsx(type, props, key) { return { type, props, key }; }
export const jsxs = jsx;
export const Fragment = Symbol('Fragment');
`;

const capacitorStub = `
export const __capacitorState = { platform: 'android', native: true, calls: [] };
export const Capacitor = {
  getPlatform: () => __capacitorState.platform,
  isNativePlatform: () => __capacitorState.native,
};
export function registerPlugin() {
  return {
    addListener(event, handler) {
      return new Promise(resolve => __capacitorState.calls.push({ event, handler, resolve }));
    },
  };
}
`;

const apiStub = `
export const cloudAuth = false;
export const __apiState = { calls: [], response: {} };
export async function api(path, options) {
  __apiState.calls.push({ path, options });
  return __apiState.response;
}
`;

const feedbackStub = `
export const __feedbackState = { calls: [] };
export function scanFeedback(ok = true) { __feedbackState.calls.push(ok); }
`;

const stubs = {
  react: reactStub,
  'react/jsx-runtime': jsxStub,
  '@capacitor/core': capacitorStub,
  'test:api': apiStub,
  'test:feedback': feedbackStub,
};

const entry = `
export { useScanAction } from './src/hooks/useScanAction.js';
export { useHardwareScanner } from './src/hooks/useHardwareScanner.js';
export { useScanner } from './src/hooks/useScanner.js';
export { ScannerModeDialog } from './src/components/ScannerModeDialog.jsx';
export { ScanToggles } from './src/components/ScanToggles.jsx';
export { __createRuntime } from 'react';
export { __capacitorState } from '@capacitor/core';
export { __apiState } from 'test:api';
export { __feedbackState } from 'test:feedback';
`;

const stubPlugin = {
  name: 'stub-test-modules',
  setup(context) {
    context.onResolve({ filter: /.*/ }, args => {
      const path = stubs[args.path] ? args.path
        : args.path.endsWith('/services/api.js') ? 'test:api'
          : args.path.endsWith('/feedback.js') ? 'test:feedback'
            : null;
      return path ? { path, namespace: 'stub' } : undefined;
    });
    context.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({ contents: stubs[args.path], loader: 'js' }));
  },
};

let loaded;

async function load() {
  if (loaded) return loaded;
  const result = await build({
    stdin: { contents: entry, resolveDir: process.cwd(), loader: 'js' },
    bundle: true, write: false, format: 'esm', platform: 'node', jsx: 'automatic', logLevel: 'silent',
    plugins: [stubPlugin],
  });
  const code = result.outputFiles[0].text;
  loaded = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
  return loaded;
}

const {
  useScanAction, useHardwareScanner, useScanner, ScannerModeDialog, ScanToggles,
  __createRuntime: createRuntime, __apiState: apiState,
  __feedbackState: feedbackState, __capacitorState: capacitorState,
} = await load();

const settle = () => new Promise(resolve => setImmediate(resolve));

function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree || typeof tree !== 'object') return [];
  return [tree, ...nodes(tree.props?.children)];
}

function findNode(tree, predicate) {
  return nodes(tree).find(predicate);
}

function click(tree, label) {
  const button = findNode(tree, node => node.type === 'button'
    && (node.props?.children === label || node.props?.['aria-label'] === label));
  assert.ok(button, `missing button ${label}`);
  button.props.onClick();
}

function renderHook(hook, props) {
  const runtime = createRuntime();
  return { runtime, result: runtime.render(hook, props) };
}

function scanActionProps(overrides = {}) {
  return {
    refresh: async () => {}, applyAudit() {}, auditIdRef: { current: 'audit-1' },
    openExpirationRequest() {},
    announce() {}, setError() {}, setDialog() {}, onScanFailed() {},
    onModeCommand: async () => {},
    ...overrides,
  };
}

function startHardwareScanner(onScan, { platform = 'android', native = true } = {}) {
  capacitorState.platform = platform;
  capacitorState.native = native;
  capacitorState.calls = [];
  const { runtime } = renderHook(useHardwareScanner, { onScan });
  runtime.flushEffects();
  return { runtime, calls: capacitorState.calls };
}

test('mode labels run the mode command and do not send a scan request', async () => {
  const commands = [];
  apiState.calls = [];
  feedbackState.calls = [];
  const { result } = renderHook(useScanAction, scanActionProps({
    onModeCommand: async command => { commands.push(command); },
  }));

  result.scan('PANTRY-MODE-FREEZER', 'add', 'Fridge');
  await result.scanQueue.current;
  result.scan('  pantry-mode-remove\n', 'add', 'Fridge');
  await result.scanQueue.current;

  assert.deepEqual(commands, [{ mode: 'add', location: 'Freezer' }, { mode: 'remove' }]);
  assert.equal(apiState.calls.length, 0);
  assert.deepEqual(feedbackState.calls, []);
});

test('a failed mode label shows an error and gives failure feedback', async () => {
  const errors = [];
  feedbackState.calls = [];
  const { result } = renderHook(useScanAction, scanActionProps({
    setError: message => errors.push(message),
    onModeCommand: async () => { throw new Error('mode offline'); },
  }));

  result.scan('PANTRY-MODE-AUDIT', 'add', 'Fridge');
  await result.scanQueue.current;

  assert.deepEqual(errors, ['Scan PANTRY-MODE-AUDIT: mode offline']);
  assert.deepEqual(feedbackState.calls, [false]);
});

test('Add mode with the expiration switch adds stock, checks details, and opens the date popup', async () => {
  const prompts = [];
  apiState.calls = [];
  apiState.response = {
    status: 'recorded',
    product: { name: 'Demo Food', quantity: 2 },
    event: { delta: 1, location: 'Fridge' },
    expirationRequest: { id: 'r2', barcode: 'FAKE123', afterAdd: true },
  };
  const { result } = renderHook(useScanAction, scanActionProps({
    openExpirationRequest: request => prompts.push(request),
  }));
  result.scan('FAKE123', 'add', 'Fridge', true);
  await result.scanQueue.current;
  const body = JSON.parse(apiState.calls.find(call => call.path === '/api/scans').options.body);
  assert.equal(body.action, 'add');
  assert.equal(body.location, 'Fridge');
  assert.equal(body.askDetails, true);
  assert.equal(body.askExpiration, true);
  assert.equal(prompts[0].id, 'r2');
  apiState.response = {};
});

test('Add mode with the details switch off queues an unknown item without opening the form', async () => {
  const dialogs = [];
  const toasts = [];
  apiState.calls = [];
  apiState.response = { status: 'needs_product', pending: { count: 1, delta: 1, stockByLocation: { Fridge: 1 } } };
  const { result } = renderHook(useScanAction, scanActionProps({
    setDialog: dialog => dialogs.push(dialog), announce: message => toasts.push(message),
  }));
  result.scan('UNKNOWN', 'add', 'Fridge', false, false);
  await result.scanQueue.current;
  const body = JSON.parse(apiState.calls.find(call => call.path === '/api/scans').options.body);
  assert.equal(body.askDetails, false);
  assert.deepEqual(dialogs, []);
  assert.deepEqual(toasts, ['Barcode queued for Fridge']);
  apiState.response = {};
});

test('Add mode with the details switch on opens the product form for an unknown item', async () => {
  const dialogs = [];
  apiState.calls = [];
  apiState.response = { status: 'needs_product', pending: { count: 1, delta: 1, stockByLocation: { Fridge: 1 } } };
  const { result } = renderHook(useScanAction, scanActionProps({
    setDialog: dialog => dialogs.push(dialog),
  }));
  result.scan('UNKNOWN', 'add', 'Fridge', false, true);
  await result.scanQueue.current;
  const body = JSON.parse(apiState.calls.find(call => call.path === '/api/scans').options.body);
  assert.equal(body.askDetails, true);
  assert.equal(dialogs[0].type, 'product');
  assert.equal(dialogs[0].barcode, 'UNKNOWN');
  assert.equal(dialogs[0].initialLocation, 'Fridge');
  apiState.response = {};
});

test('scanner settings stay when the inventory load updates the audit id first', async () => {
  globalThis.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  const auditIdRef = { current: 'legacy' };
  const auditCalls = [];
  let resolveScanner;
  apiState.calls = [];
  apiState.response = new Promise(resolve => { resolveScanner = resolve; });
  const props = {
    inventoryReady: true, applyAudit: (snapshot, expected) => auditCalls.push({ snapshot, expected }),
    auditIdRef, readAuditReport: { current: false }, manualBarcodeOpen: false,
    scanInput: { current: null }, setError() {}, announce() {},
  };
  const { runtime, result } = renderHook(useScanner, props);
  runtime.flushEffects();
  auditIdRef.current = 'loaded-audit';
  resolveScanner({ mode: 'add', location: 'Cabinets', auditId: 'loaded-audit' });
  await settle();
  const next = runtime.render(useScanner, props);
  assert.equal(apiState.calls[0].path, '/api/state?scanner=1');
  assert.equal(result.rememberedLocation, undefined);
  assert.equal(next.rememberedLocation, 'Cabinets');
  assert.equal(next.action, 'add');
  assert.equal(auditCalls[0].expected, 'legacy');
  runtime.unmount();
  apiState.response = {};
  delete globalThis.document;
  delete globalThis.window;
});

test('mode dialog clicks close the dialog and pass the chosen mode and location', () => {
  const choices = [];
  let closed = 0;
  const { result } = renderHook(ScannerModeDialog, {
    action: 'add', destination: 'Fridge', locations: ['Fridge', 'Freezer', 'Cabinets'], busy: false,
    onChoose: (mode, location) => choices.push([mode, location]), onClose: () => { closed += 1; },
  });

  click(result, 'Freezer');
  click(result, '− Remove');
  click(result, 'Audit');

  assert.deepEqual(choices, [
    ['add', 'Freezer'], ['remove', undefined], ['audit', undefined],
  ]);
  assert.equal(closed, 3);
});

test('mode dialog shows the Add switches and changes them without closing', () => {
  const expiration = [];
  const details = [];
  let closed = 0;
  const { result: dialog } = renderHook(ScannerModeDialog, {
    action: 'add', destination: 'Fridge', locations: ['Fridge', 'Freezer', 'Cabinets'], busy: false,
    onChoose() {}, onClose: () => { closed += 1; },
    askExpiration: false, setAskExpiration: value => expiration.push(value),
    askDetails: true, setAskDetails: value => details.push(value),
  });
  const toggles = findNode(dialog, node => node.type === ScanToggles);
  assert.ok(toggles);
  const { result } = renderHook(ScanToggles, toggles.props);
  const inputs = nodes(result).filter(node => node.type === 'input');
  assert.equal(inputs.length, 2);
  inputs[0].props.onChange({ target: { checked: true } });
  inputs[1].props.onChange({ target: { checked: false } });
  assert.deepEqual(expiration, [true]);
  assert.deepEqual(details, [false]);
  assert.equal(closed, 0);
});

test('mode dialog closes on close, escape, and backdrop clicks but not an inside click', () => {
  let closes = 0;
  let opened = 0;
  let nativeCloses = 0;
  const { runtime, result } = renderHook(ScannerModeDialog, {
    action: 'add', destination: 'Freezer', locations: ['Fridge', 'Freezer', 'Cabinets'], busy: false,
    onChoose() {}, onClose: () => { closes += 1; },
  });
  const dialog = findNode(result, node => node.type === 'dialog');
  dialog.props.ref.current = {
    showModal() { opened += 1; },
    close() { nativeCloses += 1; },
  };
  runtime.flushEffects();
  assert.equal(opened, 1);

  click(result, 'Close scanner mode');
  let prevented = false;
  dialog.props.onCancel({ preventDefault() { prevented = true; } });
  const box = { left: 100, right: 400, top: 50, bottom: 300 };
  const target = { getBoundingClientRect: () => box };
  dialog.props.onClick({ target, currentTarget: target, clientX: 20, clientY: 20 });
  dialog.props.onClick({ target: {}, currentTarget: target, clientX: 200, clientY: 150 });

  assert.equal(prevented, true);
  assert.equal(closes, 3);
  runtime.unmount();
  assert.equal(nativeCloses, 1);
});

test('mode dialog ignores clicks while a mode change is busy', () => {
  const choices = [];
  const { result } = renderHook(ScannerModeDialog, {
    action: 'remove', destination: undefined, locations: ['Fridge', 'Freezer', 'Cabinets'], busy: true,
    onChoose: (mode, location) => choices.push([mode, location]), onClose() {},
  });
  const buttons = nodes(result).filter(node => node.type === 'button');
  assert.ok(buttons.length > 0);
  for (const button of buttons) {
    if (button.props['aria-label'] !== 'Close scanner mode') assert.equal(button.props.disabled, true);
    button.props.onClick();
  }
  assert.deepEqual(choices, []);
});

test('hardware scanner removes its listener on unmount and stops reporting scans', async () => {
  const scans = [];
  const { runtime, calls } = startHardwareScanner(code => scans.push(code));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].event, 'scan');
  let removed = 0;
  calls[0].resolve({ remove() { removed += 1; } });
  await settle();
  assert.equal(removed, 0);

  calls[0].handler({ barcode: ' 852789008087 ' });
  assert.deepEqual(scans, ['852789008087']);

  runtime.unmount();
  assert.equal(removed, 1);
  calls[0].handler({ barcode: '999' });
  assert.deepEqual(scans, ['852789008087']);
});

test('hardware scanner removes a listener that resolves after unmount', async () => {
  const scans = [];
  const { runtime, calls } = startHardwareScanner(code => scans.push(code));
  runtime.unmount();

  let removed = 0;
  calls[0].resolve({ remove() { removed += 1; } });
  await settle();
  assert.equal(removed, 1);
  calls[0].handler({ barcode: '123456' });
  assert.deepEqual(scans, []);
});

test('hardware scanner does not register a listener outside the Android app', () => {
  const { calls } = startHardwareScanner(() => {}, { platform: 'web', native: false });
  assert.equal(calls.length, 0);
});
