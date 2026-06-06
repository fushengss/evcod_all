import { TransportFactory } from '../transports/factory.js';
import { normalizeCodexEvent } from '../normalizer.js';

export class CodexBackend {
  constructor({ transportFactory = new TransportFactory(), command = process.env.CODEX_BIN ?? 'codex' } = {}) {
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
    const args = ['exec', '--json', ...this.context.passthroughArgs, prompt];
    this.process = this.transportFactory.codex(this.command, args, { cwd: this.context.cwd });
    signal.addEventListener('abort', () => void this.process.close(), { once: true });
    this.process.start();
    for await (const event of this.process.lines()) {
      for (const message of normalizeCodexEvent(event)) {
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
