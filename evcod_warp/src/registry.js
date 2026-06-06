export class AgentRegistry {
  constructor() {
    this.factories = new Map();
  }

  register(agentType, factory) {
    if (!agentType || typeof factory !== 'function') {
      throw new Error('agent type and factory are required');
    }
    this.factories.set(agentType, factory);
    return this;
  }

  create(agentType) {
    const factory = this.factories.get(agentType);
    if (!factory) {
      throw new Error(`Unsupported agent type: ${agentType}`);
    }
    return factory();
  }

  list() {
    return [...this.factories.keys()].sort();
  }
}
