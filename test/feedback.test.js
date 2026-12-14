import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanFeedback } from '../src/feedback.js';

const vibrations = [];

globalThis.navigator ??= {};
Object.defineProperty(globalThis.navigator, 'vibrate', { value: pattern => vibrations.push(pattern), configurable: true });

// One stub serves every test, because the module keeps one audio context.
const audio = (() => {
  let oscillators = [];
  let contexts = [];
  let resumeFails = false;
  class FakeOscillator {
    constructor() { this.frequency = { value: 0 }; this.type = ''; this.started = false; this.stopped = false; }
    connect(target) { this.connectedTo = target; return target; }
    start() { this.started = true; }
    stop() { this.stopped = true; }
  }
  class FakeGain {
    constructor() { this.gain = { setValueAtTime() {}, exponentialRampToValueAtTime() {} }; }
    connect(target) { return target; }
  }
  class FakeAudioContext {
    constructor() { this.state = 'running'; this.currentTime = 0; this.destination = {}; this.resumed = 0; contexts.push(this); }
    createOscillator() { const value = new FakeOscillator(); oscillators.push(value); return value; }
    createGain() { return new FakeGain(); }
    resume() {
      this.resumed += 1;
      return resumeFails ? Promise.reject(new Error('blocked')) : Promise.resolve();
    }
  }
  return {
    FakeAudioContext,
    get oscillators() { return oscillators; },
    get contexts() { return contexts; },
    reset({ failResume = false } = {}) { oscillators = []; contexts = []; resumeFails = failResume; },
  };
})();

test('a device without audio stays silent and still vibrates', () => {
  globalThis.window = {};
  assert.doesNotThrow(() => scanFeedback(true));
  assert.deepEqual(vibrations, [30]);
});

test('a good scan plays a short high tone and a short vibration', () => {
  globalThis.window = { AudioContext: audio.FakeAudioContext };
  scanFeedback(true);
  assert.equal(audio.oscillators.length, 1);
  assert.equal(audio.oscillators[0].frequency.value, 880);
  assert.equal(audio.oscillators[0].type, 'sine');
  assert.equal(audio.oscillators[0].started, true);
  assert.equal(audio.oscillators[0].stopped, true);
  assert.deepEqual(vibrations.at(-1), 30);

  // A suspended context is resumed before the tone starts.
  audio.contexts[0].state = 'suspended';
  scanFeedback(true);
  assert.equal(audio.contexts[0].resumed, 1);
  assert.equal(audio.oscillators.length, 2);
});

test('a resume that fails is ignored', async () => {
  audio.reset({ failResume: true });
  globalThis.window = { AudioContext: audio.FakeAudioContext };
  scanFeedback(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(audio.oscillators.length, 1);
  assert.equal(audio.oscillators[0].frequency.value, 880);
});

test('a failed scan plays a lower tone and a longer vibration', () => {
  audio.reset();
  globalThis.window = { AudioContext: audio.FakeAudioContext };
  scanFeedback(false);
  assert.equal(audio.oscillators[0].frequency.value, 300);
  assert.equal(audio.oscillators[0].type, 'square');
  assert.deepEqual(vibrations.at(-1), [40, 60, 40]);
});
