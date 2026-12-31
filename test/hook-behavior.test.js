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
export default {
  useRef, useState, useCallback, useEffect,
  cloneElement(child, props) { return { ...child, props: { ...(child.props || {}), ...props } }; },
};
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
export let cloudAuth = false;
export function __setCloudAuth(value) { cloudAuth = value; }
export const __apiState = { calls: [], response: {}, error: null, onUnauthorized: null };
export function configureApi({ authenticated, onUnauthorized = null }) {
  cloudAuth = authenticated;
  __apiState.onUnauthorized = onUnauthorized;
}
export async function api(path, options) {
  __apiState.calls.push({ path, options });
  if (__apiState.error) throw __apiState.error;
  return __apiState.response;
}
export function canRetryRequest() { return false; }
export function wait(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
`;

const feedbackStub = `
export const __feedbackState = { calls: [] };
export function scanFeedback(ok = true) { __feedbackState.calls.push(ok); }
`;

const mlkitStub = `
export const __mlkitState = { scans: [], results: [] };
export const BarcodeFormat = { UpcA: 'UPC_A', UpcE: 'UPC_E', Ean13: 'EAN_13', Ean8: 'EAN_8', Code128: 'CODE_128', QrCode: 'QR_CODE' };
export const BarcodeScanner = {
  async scan(options) {
    __mlkitState.scans.push(options);
    const result = __mlkitState.results.shift();
    if (result instanceof Error) throw result;
    return result || { barcodes: [] };
  },
};
`;

const amplifyStub = `export const Amplify = { configure() {} };`;
const amplifyAuthStub = `
export const __authState = {
  session: { tokens: { idToken: { toString: () => 'id-token' } } },
  user: { username: 'amy', signInDetails: { loginId: 'amy@example.com' } },
};
export async function fetchAuthSession() { return __authState.session; }
export async function getCurrentUser() { return __authState.user; }
export async function signOut() {}
export async function signIn() { return { isSignedIn: false, nextStep: { signInStep: 'DONE' } }; }
export async function signInWithRedirect() {}
export async function confirmSignIn() { return {}; }
export async function resetPassword() { return {}; }
export async function confirmResetPassword() { return {}; }
`;
const amplifyCognitoStub = `export const cognitoUserPoolsTokenProvider = { setKeyValueStorage() {} };`;
const amplifyUtilsStub = `export const defaultStorage = {}; export const sessionStorage = {}; export const Hub = { listen: () => () => {} };`;
const brandStub = `export function Brand() { return { type: 'span', props: { children: 'Brand' } }; }`;
const runtimeConfigStub = `export async function fetchRuntimeConfig() { return null; }`;

const stubs = {
  react: reactStub,
  'react/jsx-runtime': jsxStub,
  '@capacitor/core': capacitorStub,
  '@capacitor-mlkit/barcode-scanning': mlkitStub,
  'aws-amplify': amplifyStub,
  'aws-amplify/auth': amplifyAuthStub,
  'aws-amplify/auth/cognito': amplifyCognitoStub,
  'aws-amplify/utils': amplifyUtilsStub,
  'test:api': apiStub,
  'test:feedback': feedbackStub,
  'test:brand': brandStub,
  'test:runtime-config': runtimeConfigStub,
};

const entry = `
export { useScanAction } from './src/hooks/useScanAction.js';
export { useHardwareScanner } from './src/hooks/useHardwareScanner.js';
export { useCameraScanner } from './src/hooks/useCameraScanner.js';
export { useScanner } from './src/hooks/useScanner.js';
export { useScannerEvents } from './src/hooks/useScannerEvents.js';
export { ScannerModeDialog } from './src/components/ScannerModeDialog.jsx';
export { ProductDialog } from './src/components/inventory/ProductDialog.jsx';
export { QuantityField } from './src/pages/ItemListPage.jsx';
export { useInventory, resetInventoryPrefetch } from './src/hooks/useInventory.js';
export { useAuditFeed } from './src/hooks/useAuditFeed.js';
export { useMenuFocus } from './src/hooks/useMenuFocus.js';
export { SignInGate } from './src/auth/SignInGate.jsx';
export { PagesSignInGate } from './src/auth/PagesSignInGate.jsx';
export { __authState } from 'aws-amplify/auth';
export { ScanToggles } from './src/components/ScanToggles.jsx';
export { WasteDialog } from './src/components/scanning/WasteDialog.jsx';
export { CameraDialog } from './src/components/scanning/CameraDialog.jsx';
export { LinkLabelDialog } from './src/components/scanning/LinkLabelDialog.jsx';
export { __createRuntime } from 'react';
export { __capacitorState } from '@capacitor/core';
export { __mlkitState } from '@capacitor-mlkit/barcode-scanning';
export { __apiState, __setCloudAuth } from 'test:api';
export { __feedbackState } from 'test:feedback';
`;

const stubPlugin = {
  name: 'stub-test-modules',
  setup(context) {
    context.onResolve({ filter: /.*/ }, args => {
      const path = stubs[args.path] ? args.path
        : args.path.endsWith('/services/api.js') ? 'test:api'
          : args.path.endsWith('/feedback.js') ? 'test:feedback'
            : args.path.endsWith('/components/Brand.jsx') ? 'test:brand'
              : args.path.endsWith('/auth/runtime-config.js') ? 'test:runtime-config'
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
    define: { 'import.meta.env.MODE': '"test"', 'import.meta.env.BASE_URL': '"/"' },
    plugins: [stubPlugin],
  });
  const code = result.outputFiles[0].text;
  loaded = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
  return loaded;
}

const {
  useScanAction, useHardwareScanner, useCameraScanner, useScanner, useScannerEvents, ScannerModeDialog, ProductDialog, QuantityField, ScanToggles, WasteDialog, CameraDialog, LinkLabelDialog, SignInGate, PagesSignInGate, useInventory, resetInventoryPrefetch, useAuditFeed, useMenuFocus,
  __createRuntime: createRuntime, __apiState: apiState, __setCloudAuth: setCloudAuth, __authState: authState,
  __feedbackState: feedbackState, __capacitorState: capacitorState, __mlkitState: mlkitState,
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

test('mode labels use Home locations for the Home space', async () => {
  const commands = [];
  apiState.calls = [];
  const { result } = renderHook(useScanAction, scanActionProps({
    spaceId: 'home',
    onModeCommand: async command => { commands.push(command); },
  }));

  result.scan('PANTRY-MODE-OFFICE', 'add', 'Garage');
  await result.scanQueue.current;

  assert.deepEqual(commands, [{ mode: 'add', location: 'Office' }]);
  assert.equal(apiState.calls.length, 0);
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
  click(result, 'Waste');

  assert.deepEqual(choices, [
    ['add', 'Freezer'], ['remove', undefined], ['audit', undefined], ['waste', undefined],
  ]);
  assert.equal(closed, 4);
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

test('waste dialog asks for a reason, sends it once, and can include a note', async () => {
  const confirmations = [];
  let closed = 0;
  const props = {
    prompt: { productName: 'Milk', location: 'Fridge', quantity: 2 },
    onClose: () => { closed += 1; },
    onConfirm: async payload => { confirmations.push(payload); },
  };
  const { runtime, result: first } = renderHook(WasteDialog, props);
  const dialog = findNode(first, node => node.type === 'dialog');
  dialog.props.ref.current = { showModal() {}, close() {} };
  runtime.flushEffects();

  let tree = runtime.render(WasteDialog, props);
  assert.equal(findNode(tree, node => node.type === 'button' && node.props.children === 'Waste item').props.disabled, true);
  await findNode(tree, node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  assert.equal(confirmations.length, 0);

  click(tree, 'Other');
  tree = runtime.render(WasteDialog, props);
  const note = findNode(tree, node => node.type === 'input');
  assert.ok(note);
  note.props.onChange({ target: { value: '  dropped it  ' } });
  tree = runtime.render(WasteDialog, props);
  await findNode(tree, node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  assert.equal(confirmations.length, 1);
  assert.equal(confirmations[0].reason, 'other');
  assert.equal(confirmations[0].note, 'dropped it');
  assert.equal(typeof confirmations[0].requestId, 'string');
  assert.equal(closed, 0);
  runtime.unmount();
});

test('waste dialog shows the quantity picker only when more than one item is in stock and defaults to one', () => {
  const single = {
    prompt: { productName: 'Bread', location: 'Cabinets', quantity: 1 },
    onClose() {}, onConfirm: async () => {},
  };
  const one = renderHook(WasteDialog, single);
  findNode(one.result, node => node.type === 'dialog').props.ref.current = { showModal() {}, close() {} };
  one.runtime.flushEffects();
  let tree = one.runtime.render(WasteDialog, single);
  assert.equal(findNode(tree, node => node.type === 'select'), undefined);
  assert.equal(findNode(tree, node => node.type === 'button' && node.props.children === 'Waste all'), undefined);
  assert.doesNotMatch(JSON.stringify(tree), /How many/);
  one.runtime.unmount();

  const many = {
    prompt: { productName: 'Milk', location: 'Fridge', quantity: 3 },
    onClose() {}, onConfirm: async () => {},
  };
  const three = renderHook(WasteDialog, many);
  findNode(three.result, node => node.type === 'dialog').props.ref.current = { showModal() {}, close() {} };
  three.runtime.flushEffects();
  tree = three.runtime.render(WasteDialog, many);
  const picker = findNode(tree, node => node.type === 'select');
  assert.ok(picker);
  assert.equal(picker.props.value, 1);
  assert.deepEqual(nodes(picker).filter(node => node.type === 'option').map(node => node.props.value), [1, 2, 3]);
  assert.ok(findNode(tree, node => node.type === 'button' && node.props.children === 'Waste all'));
  assert.ok(findNode(tree, node => node.type === 'button' && node.props.children === 'Waste item'));
  three.runtime.unmount();
});

test('Waste all sends the full quantity', async () => {
  const confirmations = [];
  const props = {
    prompt: { productName: 'Milk', location: 'Fridge', quantity: 3 },
    onClose() {}, onConfirm: async payload => { confirmations.push(payload); },
  };
  const { runtime, result } = renderHook(WasteDialog, props);
  findNode(result, node => node.type === 'dialog').props.ref.current = { showModal() {}, close() {} };
  runtime.flushEffects();

  let tree = runtime.render(WasteDialog, props);
  click(tree, 'Expired');
  tree = runtime.render(WasteDialog, props);
  click(tree, 'Waste all');
  tree = runtime.render(WasteDialog, props);
  assert.equal(findNode(tree, node => node.type === 'select').props.value, 3);
  assert.ok(findNode(tree, node => node.type === 'button' && node.props.children === 'Waste 3 items'));
  await findNode(tree, node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  assert.equal(confirmations.length, 1);
  assert.equal(confirmations[0].quantity, 3);
  assert.equal(confirmations[0].reason, 'expired');
  runtime.unmount();
});

test('waste dialog leaves the item alone on cancel and shows a failed confirmation', async () => {
  let closed = 0;
  const props = {
    prompt: { productName: 'Bread', location: 'Cabinets', quantity: 1 },
    onClose: () => { closed += 1; },
    onConfirm: async () => { throw new Error('This food changed. Scan it again.'); },
  };
  const { runtime, result: first } = renderHook(WasteDialog, props);
  const dialog = findNode(first, node => node.type === 'dialog');
  dialog.props.ref.current = { showModal() {}, close() {} };
  runtime.flushEffects();

  let tree = runtime.render(WasteDialog, props);
  click(tree, 'Expired');
  tree = runtime.render(WasteDialog, props);
  await findNode(tree, node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  await settle();
  tree = runtime.render(WasteDialog, props);
  assert.ok(findNode(tree, node => node.props?.role === 'alert' && String(node.props.children).includes('This food changed')));
  assert.doesNotMatch(JSON.stringify(tree), /undefined/);
  click(tree, 'Cancel');
  assert.equal(closed, 1);
  runtime.unmount();
});

test('a waste scan opens the confirmation dialog instead of changing stock at once', async () => {
  const dialogs = [];
  const toasts = [];
  apiState.calls = [];
  apiState.response = { status: 'waste_prompt', barcode: '0001', productId: '0001', productName: 'Milk', location: 'Fridge', quantity: 2, revision: 'rev-1' };
  const { result } = renderHook(useScanAction, scanActionProps({
    setDialog: dialog => dialogs.push(dialog), announce: message => toasts.push(message),
  }));
  result.scan('0001', 'waste');
  await result.scanQueue.current;
  const body = JSON.parse(apiState.calls.find(call => call.path === '/api/scans').options.body);
  assert.equal(body.action, 'waste');
  assert.equal(dialogs[0].type, 'waste');
  assert.equal(dialogs[0].prompt.productName, 'Milk');
  assert.deepEqual(toasts, []);
  apiState.response = {};
});

test('a scanner waste event shows Wasted and refreshes waste history', async () => {
  let scheduled;
  globalThis.document = { hidden: false };
  globalThis.window = { setTimeout: callback => { scheduled = callback; return 1; }, clearTimeout() {} };
  setCloudAuth(true);
  apiState.calls = [];
  apiState.response = { events: [], nextSince: '2026-12-19T00:00:00.000Z' };
  const popups = [];
  let refreshed = 0;
  let wasteRefreshed = 0;
  const { runtime } = renderHook(useScannerEvents, {
    inventoryReady: true,
    refresh: async () => { refreshed += 1; },
    setError() {},
    setScannerPopup: value => popups.push(value),
    onWasteChange: () => { wasteRefreshed += 1; },
  });
  try {
    runtime.flushEffects();
    await settle();
    apiState.response = {
      events: [{ id: 'w1', delta: -1, wasteReason: 'unknown', productName: 'Milk', location: 'Fridge' }],
      nextSince: '2026-12-19T00:00:05.000Z',
    };
    scheduled();
    await settle();
    assert.equal(refreshed, 1);
    assert.equal(wasteRefreshed, 1);
    assert.deepEqual(popups.at(-1), {
      id: 'w1', action: 'Wasted', name: 'Milk', quantity: 1, location: 'Fridge', reason: 'unknown',
    });
  } finally {
    runtime.unmount();
    setCloudAuth(false);
    apiState.response = {};
    delete globalThis.document;
    delete globalThis.window;
  }
});

test('a burst of scanner events becomes one summary popup', async () => {
  let scheduled;
  globalThis.document = { hidden: false };
  globalThis.window = { setTimeout: callback => { scheduled = callback; return 1; }, clearTimeout() {} };
  setCloudAuth(true);
  apiState.calls = [];
  apiState.response = { events: [], nextSince: '2026-12-19T00:00:00.000Z' };
  const popups = [];
  let refreshed = 0;
  let wasteRefreshed = 0;
  const { runtime } = renderHook(useScannerEvents, {
    inventoryReady: true,
    refresh: async () => { refreshed += 1; },
    setError() {},
    setScannerPopup: value => popups.push(value),
    onWasteChange: () => { wasteRefreshed += 1; },
  });
  try {
    runtime.flushEffects();
    await settle();
    const events = [
      { id: 'b1', delta: 1, productName: 'Milk', location: 'Fridge' },
      { id: 'b2', delta: -1, wasteReason: 'unknown', productName: 'Yogurt', location: 'Fridge' },
      { id: 'b3', delta: 2, productName: 'Jam', location: 'Cabinets' },
    ];
    apiState.response = { events, nextSince: '2026-12-19T00:00:05.000Z' };
    scheduled();
    await settle();
    assert.equal(refreshed, 1);
    assert.equal(wasteRefreshed, 1);
    assert.deepEqual(popups.at(-1), {
      id: 'summary:b1:3', summary: true, count: 3,
    });
    assert.equal(apiState.calls.at(-1).path, '/api/state?scannerEvents=1&since=2026-12-19T00%3A00%3A00.000Z');

    const popupCount = popups.length;
    apiState.response = { events, nextSince: '2026-12-19T00:00:10.000Z' };
    scheduled();
    await settle();
    assert.equal(popups.length, popupCount);
    assert.equal(refreshed, 1);
  } finally {
    runtime.unmount();
    setCloudAuth(false);
    apiState.response = {};
    delete globalThis.document;
    delete globalThis.window;
  }
});

test('the inventory refreshes changes from another phone while visible and on focus', async () => {
  const storage = new Map();
  const intervals = [];
  const windowListeners = {};
  const documentListeners = {};
  globalThis.window = {
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
    },
    setInterval(callback, delay) { intervals.push({ callback, delay }); return 1; },
    clearInterval() {},
    addEventListener(type, handler) { windowListeners[type] = handler; },
    removeEventListener(type, handler) { if (windowListeners[type] === handler) delete windowListeners[type]; },
  };
  globalThis.document = {
    hidden: false,
    addEventListener(type, handler) { documentListeners[type] = handler; },
    removeEventListener(type, handler) { if (documentListeners[type] === handler) delete documentListeners[type]; },
  };
  resetInventoryPrefetch();
  apiState.calls = [];
  apiState.response = { products: [{ id: 'p1', name: 'Milk' }], events: [], pendingScans: [] };
  apiState.error = null;
  const props = { spaceId: 'food', applyAudit() {}, auditIdRef: { current: 'audit-1' } };
  const { runtime } = renderHook(useInventory, props);
  try {
    runtime.flushEffects();
    await settle();
    runtime.render(useInventory, props);
    runtime.flushEffects();
    assert.equal(intervals[0].delay, 20_000);

    const firstVersion = runtime.render(useInventory, props).version;
    apiState.response = { products: [{ id: 'p1', name: 'Milk' }, { id: 'p2', name: 'Bread' }], events: [], pendingScans: [] };
    intervals[0].callback();
    await settle();
    let tree = runtime.render(useInventory, props);
    assert.deepEqual(tree.data.products.map(product => product.name), ['Milk', 'Bread']);
    assert.equal(tree.version, firstVersion + 1);

    apiState.response = { products: [{ id: 'p3', name: 'Eggs' }], events: [], pendingScans: [] };
    windowListeners.focus();
    await settle();
    tree = runtime.render(useInventory, props);
    assert.deepEqual(tree.data.products.map(product => product.name), ['Eggs']);

    let calls = apiState.calls.length;
    globalThis.document.hidden = true;
    intervals[0].callback();
    await settle();
    assert.equal(apiState.calls.length, calls);

    globalThis.document.hidden = false;
    apiState.error = new TypeError('Failed to fetch');
    calls = apiState.calls.length;
    intervals[0].callback();
    await settle();
    assert.equal(apiState.calls.length, calls + 1);

    let resolveRequest;
    apiState.error = null;
    apiState.response = new Promise(resolve => { resolveRequest = resolve; });
    calls = apiState.calls.length;
    windowListeners.focus();
    documentListeners.visibilitychange();
    assert.equal(apiState.calls.length, calls + 1);
    resolveRequest({ products: [], events: [], pendingScans: [] });
    await settle();
  } finally {
    runtime.unmount();
    assert.equal(windowListeners.focus, undefined);
    assert.equal(documentListeners.visibilitychange, undefined);
    apiState.error = null;
    apiState.response = {};
    delete globalThis.window;
    delete globalThis.document;
  }
});

test('the inventory reports offline when a later refresh fails and clears it on success', async () => {
  const storage = new Map();
  globalThis.window = {
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
    },
    setInterval: () => 1,
    clearInterval() {},
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
  resetInventoryPrefetch();
  apiState.calls = [];
  apiState.response = { products: [], events: [], pendingScans: [] };
  apiState.error = null;
  const props = { spaceId: 'food', applyAudit() {}, auditIdRef: { current: 'audit-1' } };
  const { runtime } = renderHook(useInventory, props);
  try {
    runtime.flushEffects();
    await settle();
    let tree = runtime.render(useInventory, props);
    assert.equal(tree.inventoryReady, true);
    assert.equal(tree.offline, false);

    apiState.error = new TypeError('Failed to fetch');
    await assert.rejects(tree.refresh(), /Failed to fetch/);
    tree = runtime.render(useInventory, props);
    assert.equal(tree.offline, true);

    apiState.error = null;
    apiState.response = { products: [{ id: 'p1' }], events: [], pendingScans: [] };
    await tree.refresh();
    tree = runtime.render(useInventory, props);
    assert.equal(tree.offline, false);
  } finally {
    runtime.unmount();
    apiState.error = null;
    apiState.response = {};
    delete globalThis.window;
    delete globalThis.document;
  }
});

test('scanner settings poll slowly and refresh when the tab returns', async () => {
  let interval;
  const delays = [];
  const listeners = {};
  globalThis.window = {
    setInterval(callback, delay) { delays.push(delay); interval = callback; return 1; },
    clearInterval() {},
    addEventListener(type, handler) { listeners[type] = handler; },
    removeEventListener(type, handler) { if (listeners[type] === handler) delete listeners[type]; },
  };
  globalThis.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
  setCloudAuth(true);
  apiState.calls = [];
  apiState.response = { mode: 'add', location: 'Fridge', auditId: 'audit-1' };
  const props = {
    inventoryReady: true, applyAudit() {}, auditIdRef: { current: 'audit-1' },
    readAuditReport: { current: false }, manualBarcodeOpen: false,
    scanInput: { current: null }, setError() {}, announce() {},
  };
  const { runtime } = renderHook(useScanner, props);
  try {
    runtime.flushEffects();
    await settle();
    assert.deepEqual(delays, [15_000]);
    assert.equal(apiState.calls[0].path, '/api/state?scanner=1');
    const calls = apiState.calls.length;
    listeners.focus();
    await settle();
    assert.equal(apiState.calls.length, calls + 1);
    assert.equal(interval, listeners.focus);
  } finally {
    runtime.unmount();
    setCloudAuth(false);
    apiState.response = {};
    delete globalThis.window;
    delete globalThis.document;
  }
});

test('scanner event polls slow while idle and speed up after a scan', async () => {
  let scheduled;
  const delays = [];
  globalThis.document = { hidden: false };
  globalThis.window = { setTimeout(callback, delay) { delays.push(delay); scheduled = callback; return 1; }, clearTimeout() {} };
  setCloudAuth(true);
  apiState.calls = [];
  apiState.response = { events: [], nextSince: '2026-12-19T00:00:00.000Z' };
  const { runtime } = renderHook(useScannerEvents, {
    inventoryReady: true,
    refresh: async () => {},
    setError() {},
    setScannerPopup() {},
  });
  try {
    runtime.flushEffects();
    await settle();
    assert.equal(delays[0], 5000);
    scheduled();
    await settle();
    assert.equal(delays[1], 10_000);
    scheduled();
    await settle();
    assert.equal(delays[2], 10_000);

    apiState.response = { events: [{ id: 'e1', delta: 1, productName: 'Milk', location: 'Fridge' }], nextSince: '2026-12-19T00:00:05.000Z' };
    scheduled();
    await settle();
    assert.equal(delays[3], 2500);
  } finally {
    runtime.unmount();
    setCloudAuth(false);
    apiState.response = {};
    delete globalThis.document;
    delete globalThis.window;
  }
});

test('the audit feed slows while idle, stops, and resumes on focus', async () => {
  let now = 1_000_000;
  const realNow = Date.now;
  Date.now = () => now;
  let scheduled;
  const delays = [];
  const windowListeners = {};
  const documentListeners = {};
  globalThis.window = {
    setTimeout(callback, delay) { delays.push(delay); scheduled = callback; return 1; },
    clearTimeout() {},
    addEventListener(type, handler) { windowListeners[type] = handler; },
    removeEventListener(type, handler) { if (windowListeners[type] === handler) delete windowListeners[type]; },
  };
  globalThis.document = {
    hidden: false,
    addEventListener(type, handler) { documentListeners[type] = handler; },
    removeEventListener(type, handler) { if (documentListeners[type] === handler) delete documentListeners[type]; },
  };
  setCloudAuth(true);
  apiState.calls = [];
  apiState.response = { auditId: 'audit-1', auditScans: [] };
  const applied = [];
  const props = { auditing: true, applyAudit: (...args) => applied.push(args), auditIdRef: { current: 'audit-1' } };
  const { runtime } = renderHook(useAuditFeed, props);
  try {
    runtime.flushEffects();
    await settle();
    assert.deepEqual(delays, [1250]);
    assert.equal(apiState.calls.at(-1).path, '/api/state?auditFeed=1');
    let tree = runtime.render(useAuditFeed, props);
    assert.equal(tree.paused, false);

    now += 5000;
    apiState.response = { auditId: 'audit-1', auditScans: [{ id: 's1', at: '2026-12-29T00:00:00.000Z' }] };
    scheduled();
    await settle();
    assert.equal(applied.length, 2);
    assert.equal(delays[1], 1250);

    now += 20_000;
    scheduled();
    await settle();
    assert.equal(delays[2], 5000);

    // Taps do not add requests while the feed is still running.
    let calls = apiState.calls.length;
    windowListeners.pointerdown({ type: 'pointerdown' });
    await settle();
    assert.equal(apiState.calls.length, calls);

    now += 50_000;
    scheduled();
    await settle();
    assert.equal(delays.length, 3);
    tree = runtime.render(useAuditFeed, props);
    assert.equal(tree.paused, true);

    calls = apiState.calls.length;
    const focusedAt = delays.length;
    windowListeners.focus({ type: 'focus' });
    await settle();
    assert.equal(apiState.calls.length, calls + 1);
    assert.equal(delays.length, focusedAt + 1);
    assert.equal(delays.at(-1), 1250);
    tree = runtime.render(useAuditFeed, props);
    assert.equal(tree.paused, false);

    // A tap resumes the feed after it stops again.
    now += 70_000;
    scheduled();
    await settle();
    assert.equal(delays.length, focusedAt + 1);
    calls = apiState.calls.length;
    windowListeners.pointerdown({ type: 'pointerdown' });
    await settle();
    assert.equal(apiState.calls.length, calls + 1);
    assert.equal(delays.length, focusedAt + 2);
    assert.equal(runtime.render(useAuditFeed, props).paused, false);
  } finally {
    runtime.unmount();
    Date.now = realNow;
    setCloudAuth(false);
    apiState.response = {};
    delete globalThis.window;
    delete globalThis.document;
  }
});

test('the audit feed does not add a request while one is in flight', async () => {
  const delays = [];
  const windowListeners = {};
  const documentListeners = {};
  globalThis.window = {
    setTimeout(callback, delay) { delays.push(delay); return 1; },
    clearTimeout() {},
    addEventListener(type, handler) { windowListeners[type] = handler; },
    removeEventListener(type, handler) { if (windowListeners[type] === handler) delete windowListeners[type]; },
  };
  globalThis.document = {
    hidden: false,
    addEventListener(type, handler) { documentListeners[type] = handler; },
    removeEventListener(type, handler) { if (documentListeners[type] === handler) delete documentListeners[type]; },
  };
  setCloudAuth(true);
  apiState.calls = [];
  let resolve;
  apiState.response = new Promise(done => { resolve = done; });
  const props = { auditing: true, applyAudit() {}, auditIdRef: { current: 'audit-1' } };
  const { runtime } = renderHook(useAuditFeed, props);
  try {
    runtime.flushEffects();
    assert.equal(apiState.calls.length, 1);
    assert.deepEqual(delays, []);
    windowListeners.focus({ type: 'focus' });
    documentListeners.visibilitychange({ type: 'visibilitychange' });
    assert.equal(apiState.calls.length, 1);
    resolve({ auditId: 'audit-1', auditScans: [] });
    await settle();
    assert.deepEqual(delays, [1250]);
  } finally {
    runtime.unmount();
    setCloudAuth(false);
    apiState.response = {};
    delete globalThis.window;
    delete globalThis.document;
  }
});

test('a 401 returns the sign-in gate to the sign-in screen', async () => {
  const removed = [];
  globalThis.window = { localStorage: { removeItem(key) { removed.push(key); } } };
  apiState.calls = [];
  apiState.response = {};
  apiState.error = null;
  apiState.onUnauthorized = null;
  setCloudAuth(false);
  const props = {
    runtimeConfig: { userPoolId: 'pool', userPoolClientId: 'client', apiBaseUrl: '' },
    children: { type: 'div', props: { children: 'Inventory app' } },
  };
  const { runtime } = renderHook(SignInGate, props);
  try {
    runtime.flushEffects();
    await settle();
    await settle();
    let tree = runtime.render(SignInGate, props);
    assert.ok(findNode(tree, node => node.props?.signedInEmail === 'amy@example.com'), JSON.stringify(tree));
    assert.equal(typeof apiState.onUnauthorized, 'function');
    assert.equal(apiState.calls[0].path, '/api/state?recentActivity=1');

    apiState.onUnauthorized(new Error('Sign in again to continue.'));
    tree = runtime.render(SignInGate, props);
    assert.equal(findNode(tree, node => node.props?.signedInEmail), undefined);
    const notice = findNode(tree, node => node.props?.role === 'status');
    assert.match(String(notice.props.children), /Your sign-in expired\. Sign in again\./);
    assert.ok(removed.length > 0);

    const passwordInput = () => findNode(tree, node => node.type === 'input' && node.props?.autoComplete === 'current-password');
    passwordInput().props.onChange({ target: { value: 'secret' } });
    tree = runtime.render(SignInGate, props);
    click(tree, 'Show');
    tree = runtime.render(SignInGate, props);
    assert.equal(passwordInput().props.type, 'text');
    assert.equal(passwordInput().props.value, 'secret');
    apiState.onUnauthorized(new Error('Sign in again to continue.'));
    tree = runtime.render(SignInGate, props);
    assert.equal(passwordInput().props.type, 'password');
    assert.equal(passwordInput().props.value, '');
    assert.equal(findNode(tree, node => node.props?.['aria-label'] === 'Show password').props['aria-pressed'], false);
  } finally {
    runtime.unmount();
    apiState.onUnauthorized = null;
    setCloudAuth(false);
    delete globalThis.window;
  }
});

test('the mobile menu traps Tab, moves focus in, and returns focus on close', () => {
  const previousDocument = globalThis.document;
  const listeners = new Map();
  let focused = { name: 'background' };
  let selector = '';
  const make = name => { const node = { name, focus() { focused = node; } }; return node; };
  const first = make('first');
  const last = make('last');
  let items = [first, last];
  const menu = {
    name: 'menu',
    querySelector(value) { selector = value; return items[0] || null; },
    querySelectorAll(value) { selector = value; return items; },
    contains(node) { return items.includes(node); },
    focus() { focused = menu; },
  };
  const button = { name: 'button', focus() { focused = button; } };
  globalThis.document = {
    get activeElement() { return focused; },
    addEventListener(type, handler) { listeners.set(type, handler); },
    removeEventListener(type, handler) { if (listeners.get(type) === handler) listeners.delete(type); },
  };
  try {
    const { runtime, result } = renderHook(useMenuFocus, false);
    result.menu.current = menu;
    result.button.current = button;
    runtime.flushEffects();
    assert.equal(focused.name, 'background');

    runtime.render(useMenuFocus, true);
    runtime.flushEffects();
    assert.match(selector, /a\[href\]/);
    assert.match(selector, /button:not\(\[disabled\]\)/);
    assert.equal(focused, first);
    assert.equal(listeners.has('keydown'), true);

    const pressTab = (target, shiftKey = false) => {
      focused = target;
      let prevented = false;
      listeners.get('keydown')({ key: 'Tab', shiftKey, preventDefault() { prevented = true; } });
      return prevented;
    };
    assert.equal(pressTab(first), false);
    assert.equal(pressTab(last), true);
    assert.equal(focused, first);
    assert.equal(pressTab(first, true), true);
    assert.equal(focused, last);
    assert.equal(pressTab({ name: 'background' }), true);
    assert.equal(focused, first);

    runtime.render(useMenuFocus, false);
    runtime.flushEffects();
    assert.equal(focused, button);
    assert.equal(listeners.has('keydown'), false);

    items = [];
    runtime.render(useMenuFocus, true);
    runtime.flushEffects();
    assert.equal(focused, menu);
    assert.equal(pressTab({ name: 'background' }), true);
    assert.equal(focused, menu);

    runtime.render(useMenuFocus, false);
    runtime.flushEffects();
    assert.equal(focused, button);
    runtime.unmount();
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test('a 401 returns the website sign-in gate to the sign-in screen', async () => {
  const removed = [];
  const previousWindow = globalThis.window;
  globalThis.window = { location: { origin: 'https://site.test' }, localStorage: { removeItem(key) { removed.push(key); } } };
  apiState.calls = [];
  apiState.response = {};
  apiState.error = null;
  apiState.onUnauthorized = null;
  setCloudAuth(false);
  const originalSession = authState.session;
  authState.session = { tokens: { idToken: { payload: { email: 'amy@example.com' } } } };
  const props = {
    runtimeConfig: {
      userPoolId: 'pool', userPoolClientId: 'client', apiBaseUrl: 'https://api.test',
      siteUrl: 'https://site.test/', authDomain: 'example.auth.us-east-1.amazoncognito.com',
    },
    children: { type: 'div', props: { children: 'Inventory app' } },
  };
  const { runtime } = renderHook(PagesSignInGate, props);
  try {
    runtime.flushEffects();
    await settle();
    await settle();
    let tree = runtime.render(PagesSignInGate, props);
    assert.ok(findNode(tree, node => node.props?.signedInEmail === 'amy@example.com'), JSON.stringify(tree));
    assert.equal(typeof apiState.onUnauthorized, 'function');
    apiState.onUnauthorized(new Error('Sign in again to continue.'));
    tree = runtime.render(PagesSignInGate, props);
    assert.equal(findNode(tree, node => node.props?.signedInEmail), undefined);
    const alert = findNode(tree, node => node.props?.role === 'alert');
    assert.match(String(alert.props.children), /Your sign-in expired\. Sign in again\./);
    assert.ok(removed.length > 0);
  } finally {
    runtime.unmount();
    authState.session = originalSession;
    apiState.onUnauthorized = null;
    setCloudAuth(false);
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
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

test('camera dialog keeps its stream running and uses the latest scan handler when the handler changes', async () => {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  let getUserMediaCalls = 0;
  let stops = 0;
  let resolveDetect;
  const track = { stop() { stops += 1; } };
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
  const video = { srcObject: null, readyState: 2, play: async () => {} };
  const dialog = { showModal() {}, close() {} };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { userAgent: 'test', mediaDevices: { getUserMedia: async () => { getUserMediaCalls += 1; return stream; } } },
  });
  globalThis.window = {
    BarcodeDetector: function () { this.detect = () => new Promise(resolve => { resolveDetect = resolve; }); },
    setTimeout: () => 0, clearTimeout() {},
  };
  try {
    const firstScans = [];
    const secondScans = [];
    const props = onScan => ({ onClose() {}, onScan, location: 'Fridge', audit: undefined, error: '' });
    const { runtime, result } = renderHook(CameraDialog, props(code => firstScans.push(code)));
    findNode(result, node => node.type === 'dialog').props.ref.current = dialog;
    findNode(result, node => node.type === 'video').props.ref.current = video;
    runtime.flushEffects();
    await settle();
    await settle();
    assert.equal(getUserMediaCalls, 1);

    const rerendered = runtime.render(CameraDialog, props(code => secondScans.push(code)));
    findNode(rerendered, node => node.type === 'dialog').props.ref.current = dialog;
    findNode(rerendered, node => node.type === 'video').props.ref.current = video;
    runtime.flushEffects();
    assert.equal(getUserMediaCalls, 1);
    assert.equal(stops, 0);

    resolveDetect([{ rawValue: '0123456' }]);
    await settle();
    assert.deepEqual(firstScans, []);
    assert.deepEqual(secondScans, ['0123456']);

    runtime.unmount();
    assert.equal(stops, 1);
  } finally {
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
    else delete globalThis.navigator;
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else delete globalThis.window;
  }
});

test('camera dialog switch button cycles to the next video input camera', async () => {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const requests = [];
  const stopped = [];
  const makeStream = id => {
    const track = { getSettings: () => ({ deviceId: id }), stop() { stopped.push(id); } };
    return { getTracks: () => [track], getVideoTracks: () => [track] };
  };
  const video = { srcObject: null, readyState: 2, play: async () => {} };
  const dialog = { showModal() {}, close() {} };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      userAgent: 'test',
      mediaDevices: {
        enumerateDevices: async () => [
          { kind: 'videoinput', deviceId: 'back-ultra' },
          { kind: 'videoinput', deviceId: 'back-wide' },
          { kind: 'audioinput', deviceId: 'mic' },
        ],
        getUserMedia: async constraints => {
          requests.push(constraints);
          return makeStream(requests.length === 1 ? 'back-ultra' : 'back-wide');
        },
      },
    },
  });
  globalThis.window = {
    BarcodeDetector: function () { this.detect = () => new Promise(() => {}); },
    setTimeout: () => 0, clearTimeout() {},
  };
  try {
    const props = { onClose() {}, onScan() {}, location: 'Fridge', audit: undefined, error: '' };
    const { runtime, result } = renderHook(CameraDialog, props);
    findNode(result, node => node.type === 'dialog').props.ref.current = dialog;
    findNode(result, node => node.type === 'video').props.ref.current = video;
    runtime.flushEffects();
    await settle();
    await settle();
    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0].video, { facingMode: { ideal: 'environment' } });

    click(result, 'Switch camera');
    await settle();
    const rerendered = runtime.render(CameraDialog, props);
    findNode(rerendered, node => node.type === 'dialog').props.ref.current = dialog;
    findNode(rerendered, node => node.type === 'video').props.ref.current = video;
    runtime.flushEffects();
    await settle();
    await settle();
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[1].video, { deviceId: { exact: 'back-wide' } });
    assert.deepEqual(stopped, ['back-ultra']);
    assert.equal(video.srcObject.getVideoTracks()[0].getSettings().deviceId, 'back-wide');

    runtime.unmount();
    assert.deepEqual(stopped, ['back-ultra', 'back-wide']);
  } finally {
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
    else delete globalThis.navigator;
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else delete globalThis.window;
  }
});

test('the link label dialog picks the original item first, then takes the label code', async () => {
  const products = [
    { id: '0001', barcode: '0001', name: 'Milk', brand: 'Farm', location: 'Fridge', quantity: 2 },
    { id: 'm1', barcode: '', name: 'Loose apples', brand: '', location: 'Cabinets', quantity: 6 },
  ];
  const space = { item: 'food', items: 'foods' };
  capacitorState.platform = 'android';
  capacitorState.native = true;
  capacitorState.calls = [];
  const props = { space, products, onClose() {}, onLink() {} };
  const { runtime, result } = renderHook(LinkLabelDialog, props);
  findNode(result, node => node.type === 'dialog').props.ref.current = { showModal() {}, close() {} };
  runtime.flushEffects();
  const view = () => runtime.render(LinkLabelDialog, props);
  const hasText = (tree, text) => nodes(tree).some(node => typeof node.props?.children === 'string' && node.props.children.includes(text));
  const textOf = node => typeof node === 'string' ? node : Array.isArray(node) ? node.map(textOf).join('') : node?.props ? textOf(node.props.children) : '';
  const input = (tree, label) => findNode(tree, node => node.type === 'input' && node.props['aria-label'] === label);
  const button = (tree, text) => findNode(tree, node => node.type === 'button' && textOf(node).includes(text));
  const alertText = tree => String(findNode(tree, node => node.props?.role === 'alert').props.children);
  const hardwareScan = value => {
    const call = capacitorState.calls.filter(entry => entry.event === 'scan').at(-1);
    assert.ok(call, 'the hardware scan listener is registered');
    call.handler({ barcode: value });
    return view();
  };

  let tree = view();
  assert.equal(hasText(tree, 'Milk'), false, 'the full item list is hidden until you search');
  assert.equal(hasText(tree, 'Loose apples'), false);
  assert.equal(input(tree, 'Label code'), undefined);

  tree = hardwareScan('K7M2-9QXA');
  assert.match(alertText(tree), /Scan the original food barcode first/);
  assert.equal(input(tree, 'Label code'), undefined);

  tree = hardwareScan('9999999999999');
  assert.match(alertText(tree), /No food has barcode 9999999999999/);

  capacitorState.platform = 'web';
  capacitorState.native = false;
  button(view(), 'Scan with camera').props.onClick();
  tree = view();
  let camera = findNode(tree, node => node.props?.title === 'Scan the original item barcode');
  assert.ok(camera, 'the camera asks for the original item barcode');
  camera.props.onClose();
  tree = view();
  assert.equal(findNode(tree, node => node.props?.title), undefined);

  tree = hardwareScan('0001');
  assert.equal(hasText(tree, 'Milk'), true);
  assert.equal(input(tree, 'Label code').props.value, '');

  button(view(), 'Scan with camera').props.onClick();
  tree = view();
  camera = findNode(tree, node => node.props?.title === 'Scan the printed label code');
  assert.ok(camera, 'the camera asks for the printed label code');
  camera.props.onScan('k7m2-9qxa');
  tree = view();
  assert.equal(input(tree, 'Label code').props.value, 'K7M2-9QXA');

  tree = hardwareScan('0001');
  assert.match(alertText(tree), /That is not a label code from the printed sheet\./);
  assert.equal(input(tree, 'Label code').props.value, 'K7M2-9QXA');

  button(tree, 'Change food').props.onClick();
  tree = view();
  assert.equal(input(tree, 'Label code'), undefined);
  input(tree, 'Original food barcode or search').props.onChange({ target: { value: 'Loose' } });
  tree = view();
  assert.equal(hasText(tree, 'Loose apples'), true);
  assert.equal(hasText(tree, 'Milk'), false);
  button(tree, 'Loose apples').props.onClick();
  tree = view();
  assert.equal(hasText(tree, 'Loose apples'), true);
  assert.equal(input(tree, 'Label code').props.value, 'K7M2-9QXA');
});

test('native camera scanner sends scanned barcodes and keeps the web dialog for browsers', async () => {
  capacitorState.platform = 'ios';
  capacitorState.native = true;
  mlkitState.scans = [];
  mlkitState.results = [{ barcodes: [{ rawValue: '036000291452' }] }];
  const scans = [];
  const web = [];
  const errors = [];
  const { result } = renderHook(useCameraScanner, {
    onScan: code => scans.push(code),
    continuous: false,
    openWebCamera: () => web.push('web'),
    setError: message => { if (message) errors.push(message); },
  });
  await result.openCamera();
  assert.deepEqual(mlkitState.scans[0], {
    formats: ['UPC_A', 'UPC_E', 'EAN_13', 'EAN_8', 'CODE_128', 'QR_CODE'],
    autoZoom: true,
  });
  assert.deepEqual(scans, ['036000291452']);
  assert.deepEqual(web, []);
  assert.deepEqual(errors, []);

  capacitorState.platform = 'web';
  capacitorState.native = false;
  mlkitState.scans = [];
  await result.openCamera();
  assert.deepEqual(mlkitState.scans, []);
  assert.deepEqual(web, ['web']);
});

test('native camera scanner stays open in Audit mode until canceled', async () => {
  capacitorState.platform = 'android';
  capacitorState.native = true;
  mlkitState.scans = [];
  mlkitState.results = [
    { barcodes: [{ rawValue: '111' }] },
    { barcodes: [{ rawValue: '222' }] },
    new Error('scan canceled.'),
  ];
  const scans = [];
  const web = [];
  const errors = [];
  const { result } = renderHook(useCameraScanner, {
    onScan: code => scans.push(code),
    continuous: true,
    openWebCamera: () => web.push('web'),
    setError: message => { if (message) errors.push(message); },
  });
  await result.openCamera();
  assert.deepEqual(scans, ['111', '222']);
  assert.equal(mlkitState.scans.length, 3);
  assert.deepEqual(web, []);
  assert.deepEqual(errors, []);
});

test('native camera scanner reports errors and falls back to the web dialog when the scanner is missing', async () => {
  capacitorState.platform = 'android';
  capacitorState.native = true;
  const scans = [];
  const web = [];
  const errors = [];
  const { result } = renderHook(useCameraScanner, {
    onScan: code => scans.push(code),
    continuous: false,
    openWebCamera: () => web.push('web'),
    setError: message => { if (message) errors.push(message); },
  });

  mlkitState.scans = [];
  mlkitState.results = [new Error('User denied access to camera.')];
  await result.openCamera();
  assert.deepEqual(errors, ['Allow camera access in your device settings, then try again.']);
  assert.deepEqual(web, []);

  errors.length = 0;
  mlkitState.results = [new Error('No capture device available.')];
  await result.openCamera();
  assert.deepEqual(errors, ['No camera was found. Use the scan field or manual entry instead.']);

  errors.length = 0;
  mlkitState.results = [new Error('The scan failed.')];
  await result.openCamera();
  assert.deepEqual(errors, ['The camera could not open. Try again, or use the scan field.']);

  errors.length = 0;
  mlkitState.results = [new Error('The Google Barcode Scanner Module is not available. You must install it first using the installGoogleBarcodeScannerModule method.')];
  await result.openCamera();
  assert.deepEqual(web, ['web']);
  assert.deepEqual(errors, []);

  mlkitState.results = [{ barcodes: [] }];
  await result.openCamera();
  assert.deepEqual(scans, []);
  assert.equal(errors.length, 0);
});

test('skip expiration shows the error and ignores a second click while busy', async () => {
  let calls = 0;
  let rejectSkip;
  const props = {
    existingProduct: {
      id: '0001', barcode: '0001', name: 'Milk', brand: 'Farm', category: 'Dairy', unit: 'item',
      location: 'Fridge', quantity: 1, stockByLocation: { Fridge: 1 },
      expirationDate: '2027-01-10', lots: [{ expirationDate: '2027-01-10', quantity: 1, location: 'Fridge' }],
    },
    expirationRequest: { id: 'r1', barcode: '0001', afterAdd: true, quantity: 1, location: 'Fridge' },
    onClose() {}, onSave() {},
    onSkipExpiration() {
      calls += 1;
      return new Promise((resolve, reject) => { rejectSkip = reject; });
    },
  };
  const { runtime, result: first } = renderHook(ProductDialog, props);
  const dialog = findNode(first, node => node.type === 'dialog');
  dialog.props.ref.current = { showModal() {}, close() {} };
  runtime.flushEffects();
  let tree = runtime.render(ProductDialog, props);
  const skipButton = () => findNode(tree, node => node.type === 'button'
    && (node.props.children === 'Skip expiration' || node.props.children === 'Skipping…'));
  const firstClick = skipButton().props.onClick();
  const secondClick = skipButton().props.onClick();
  assert.equal(calls, 1);

  tree = runtime.render(ProductDialog, props);
  assert.equal(skipButton().props.children, 'Skipping…');
  assert.equal(skipButton().props.disabled, true);
  assert.equal(findNode(tree, node => node.type === 'button' && node.props.children === 'Save date').props.disabled, true);

  rejectSkip(new Error('The scan was already handled or the product is unavailable. Scan it again if needed.'));
  await Promise.all([firstClick, secondClick]);
  tree = runtime.render(ProductDialog, props);
  assert.equal(skipButton().props.children, 'Skip expiration');
  assert.equal(skipButton().props.disabled, false);
  const alert = findNode(tree, node => node.props?.role === 'alert');
  assert.match(String(alert.props.children), /already handled/);
  runtime.unmount();
});

test('a failed quantity save restores the shown amount and blocks a second commit', async () => {
  let calls = 0;
  let finish;
  const props = {
    value: 2, unit: 'carton', name: 'Milk',
    onCommit() { calls += 1; return new Promise(resolve => { finish = resolve; }); },
  };
  const { runtime, result } = renderHook(QuantityField, props);
  const initial = findNode(result, node => node.type === 'input');
  assert.equal(initial.props.value, '2');
  assert.equal(initial.props['aria-label'], 'Quantity of Milk in cartons');
  initial.props.onChange({ target: { value: '9' } });
  let tree = runtime.render(QuantityField, props);
  const edited = findNode(tree, node => node.type === 'input');
  assert.equal(edited.props.value, '9');

  const firstCommit = edited.props.onBlur();
  const secondCommit = edited.props.onBlur();
  assert.equal(calls, 1);
  tree = runtime.render(QuantityField, props);
  assert.equal(findNode(tree, node => node.type === 'input').props.readOnly, true);

  finish(false);
  await Promise.all([firstCommit, secondCommit]);
  tree = runtime.render(QuantityField, props);
  const restored = findNode(tree, node => node.type === 'input');
  assert.equal(restored.props.value, '2');
  assert.equal(restored.props.readOnly, false);
  runtime.unmount();
});

test('blank or negative amounts do not change stock', async () => {
  let calls = 0;
  const props = {
    value: 3, unit: 'jar', name: 'Jam',
    onCommit() { calls += 1; return Promise.resolve(true); },
  };
  const { runtime, result } = renderHook(QuantityField, props);
  const input = findNode(result, node => node.type === 'input');
  for (const text of ['', '   ', '-2']) {
    input.props.onChange({ target: { value: text } });
    let tree = runtime.render(QuantityField, props);
    await findNode(tree, node => node.type === 'input').props.onBlur();
    tree = runtime.render(QuantityField, props);
    assert.equal(findNode(tree, node => node.type === 'input').props.value, '3');
  }
  assert.equal(calls, 0);
  runtime.unmount();
});

test('a failed save restores the newest quantity from the parent', async () => {
  let finish;
  const firstProps = {
    value: 2, unit: 'cup', name: 'Yogurt',
    onCommit() { return new Promise(resolve => { finish = resolve; }); },
  };
  const { runtime, result } = renderHook(QuantityField, firstProps);
  const input = findNode(result, node => node.type === 'input');
  input.props.onChange({ target: { value: '9' } });
  let tree = runtime.render(QuantityField, firstProps);
  const commit = findNode(tree, node => node.type === 'input').props.onBlur();
  const updatedProps = { ...firstProps, value: 5 };
  runtime.render(QuantityField, updatedProps);
  runtime.flushEffects();
  runtime.render(QuantityField, updatedProps);
  finish(false);
  await commit;
  tree = runtime.render(QuantityField, updatedProps);
  assert.equal(findNode(tree, node => node.type === 'input').props.value, '5');
  runtime.unmount();
});
