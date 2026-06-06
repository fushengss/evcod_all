export class FakeBackend {
  async initialize(context) {
    this.context = context;
  }

  async newSession() {
    return {};
  }

  async prompt({ prompt, signal }) {
    const chunks = [`Fake ${this.context.agentType} received: `, prompt, '\n', 'Synchronized through evcod CORE.'];
    for (const chunk of chunks) {
      if (signal.aborted) throw new Error('prompt cancelled');
      await delay(20);
      await this.context.emit({ kind: 'text', content: chunk, status: 'streaming' });
    }
    await this.context.emit({ kind: 'usage', status: 'completed', payload: { inputTokens: prompt.length, outputTokens: chunks.join('').length } });
  }

  async cancelPrompt() {}
  async respondToPermission() {}
  async disconnect() {}
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
