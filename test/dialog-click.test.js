import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isBackdropClick } from '../src/app/dialog-click.js';

const box = { left: 100, right: 400, top: 50, bottom: 300 };
const event = ({ x = 0, y = 0, inside = false } = {}) => {
  const dialog = { getBoundingClientRect: () => box };
  return { target: inside ? {} : dialog, currentTarget: dialog, clientX: x, clientY: y };
};

test('a click outside the dialog box closes it', () => {
  assert.equal(isBackdropClick(event({ x: 20, y: 20 })), true);
  assert.equal(isBackdropClick(event({ x: 500, y: 200 })), true);
  assert.equal(isBackdropClick(event({ x: 200, y: 400 })), true);
});

test('a click on the dialog padding keeps it open', () => {
  assert.equal(isBackdropClick(event({ x: 110, y: 60 })), false);
  assert.equal(isBackdropClick(event({ x: 390, y: 290 })), false);
});

test('a click inside the dialog content keeps it open', () => {
  assert.equal(isBackdropClick(event({ x: 200, y: 150, inside: true })), false);
});
