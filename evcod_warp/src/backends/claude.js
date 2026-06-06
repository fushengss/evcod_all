import { TransportFactory } from '../transports/factory.js';
import { normalizeClaudeEvent } from '../normalizer.js';

export class ClaudeBackend {
  constructor({ transportFactory = new TransportFactory(), command = process.env.HAPI_CLAUDE_BIN ?? process.env.CLAUDE_BIN ?? 'claude' } = {}) {
    this.transportFactory = transportFactory;
    this.command = command;
    this.process = undefined;
  }

  async initialize(context) {
    this.context = context;
  }

  async newSession() {
    return {};
  }

  async prompt({ prompt, signal }) {
    const args = ['-p', '--output-format=stream-json', '--verbose', '--input-format=stream-json', ...this.context.passthroughArgs];
    this.process = this.transportFactory.jsonl(this.command, args, { cwd: this.context.cwd });
    const child = this.process.start();
    child.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: prompt }] } })}\n`);
    child.stdin.end();
    signal.addEventListener('abort', () => void this.process.close(), { once: true });
    for await (const event of this.process.lines()) {
      for (const message of normalizeClaudeEvent(event)) {
        await this.context.emit(message);
      }
    }
  }

  async cancelPrompt() {
    await this.process?.close();
  }

  async respondToPermission() {}

  async disconnect() {
    await this.process?.close();
  }
}
