import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

/* public/events.js is a classic script for the dashboard: run here with a window of its own. */
const window = {};
vm.runInNewContext(readFileSync(new URL('../public/events.js', import.meta.url), 'utf8'), { window, Object });
const { means } = window.FootwornEvents;

test('a known event has its line, any other none', () => {
  assert.equal(means('lang'), 'Changed the language');
  for (const name of ['never-sent', 'constructor', '']) assert.equal(means(name), '');
});
