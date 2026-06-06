import { TransportFactory } from '../transports/factory.js';
import { normalizeAcpNotification } from '../normalizer.js';

export class OpenCodeBackend {
  constructor({ transportFactory = new TransportFactory(), command = process.env.OPENCODE_BIN ?? 'opencode' } = {}) {
    this.transportFactory = transportFactory;
    this.command = command;
    this.transport = undefined;
    this.sessionId = undefined;
  }

  async initialize(context) {
    this.context = context;
    this.transport = this.transportFactory.jsonRpc(this.command, ['acp', '--cwd', context.cwd], { cwd: context.cwd });
    this.transport.on('notification', async (frame) => {
      for (const message of normalizeAcpNotification(frame)) {
        await this.context.emit(message);
      }
    });
    this.transport.start();
    try {
      await this.transport.request('initialize', {
        protocolVersion: 1,
        clientCapabilities: { _meta: { 'terminal-auth': true } },
        clientInfo: { name: 'evcod-warp', version: '0.1.0' },
      });
    } catch (error) {
      throw new Error(`OpenCode ACP is not available from ${this.command}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async newSession() {
    const result = await this.transport.request('session/new', { cwd: this.context.cwd, mcpServers: [] });
    this.sessionId = result?.sessionId ?? result?.id;
    return result ?? {};
  }

  async prompt({ prompt }) {
    if (!this.sessionId) await this.newSession();
    await this.transport.request('session/prompt', { sessionId: this.sessionId, prompt: [{ type: 'text', text: prompt }] });
  }

  async cancelPrompt() {
    if (this.sessionId) this.transport.notify('session/cancel', { sessionId: this.sessionId });
  }

  async respondToPermission(input) {
    this.transport.notify('permission/respond', input);
  }

  async disconnect() {
    await this.transport?.close();
  }
}
