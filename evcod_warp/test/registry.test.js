import test from 'node:test';
import assert from 'node:assert/strict';
import { AgentRegistry } from '../src/registry.js';
import { createDefaultRegistry } from '../src/backends/index.js';

test('registry registers, creates, and lists agents', () => {
  const registry = new AgentRegistry().register('fake', () => ({ ok: true }));
  assert.deepEqual(registry.list(), ['fake']);
  assert.deepEqual(registry.create('fake'), { ok: true });
  assert.throws(() => registry.create('missing'), /Unsupported agent type/);
});

test('default registry exposes planned backends', () => {
  assert.deepEqual(createDefaultRegistry().list(), ['claude', 'codex', 'fake', 'opencode']);
});
