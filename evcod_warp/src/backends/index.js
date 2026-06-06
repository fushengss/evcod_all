import { AgentRegistry } from '../registry.js';
import { FakeBackend } from './fake.js';
import { ClaudeBackend } from './claude.js';
import { OpenCodeBackend } from './opencode.js';
import { CodexBackend } from './codex.js';

export function createDefaultRegistry() {
  return new AgentRegistry()
    .register('fake', () => new FakeBackend())
    .register('claude', () => new ClaudeBackend())
    .register('opencode', () => new OpenCodeBackend())
    .register('codex', () => new CodexBackend());
}
