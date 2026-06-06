import { EventEmitter } from 'node:events';
import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';

export class JsonRpcStdioTransport extends EventEmitter {
  constructor(command, args, options = {}) {
    super();
    this.command = command;
    this.args = args;
    this.options = options;
    this.nextId = 1;
    this.pending = new Map();
    this.child = undefined;
  }

  start() {
    this.child = spawn(this.command, this.args, {
      cwd: this.options.cwd,
      env: { ...process.env, ...(this.options.env ?? {}) },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const rl = createInterface({ input: this.child.stdout, crlfDelay: Infinity });
    rl.on('line', (line) => this.handleLine(line));
    this.child.stderr?.on('data', (chunk) => this.emit('stderr', chunk.toString()));
    this.child.on('close', (code) => this.rejectAll(new Error(`${this.command} exited with code ${code}`)));
    return this.child;
  }

  request(method, params = {}) {
    if (!this.child?.stdin?.writable) throw new Error('transport is not started');
    const id = this.nextId++;
    const frame = { jsonrpc: '2.0', id, method, params };
    this.child.stdin.write(`${JSON.stringify(frame)}\n`);
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
    });
  }

  notify(method, params = {}) {
    if (!this.child?.stdin?.writable) throw new Error('transport is not started');
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  handleLine(line) {
    const trimmed = line.trim();
    if (!trimmed) return;
    let frame;
    try {
      frame = JSON.parse(trimmed);
    } catch {
      this.emit('notification', { method: 'stdout/text', params: { text: trimmed } });
      return;
    }
    if (frame.id !== undefined && this.pending.has(frame.id)) {
      const pending = this.pending.get(frame.id);
      this.pending.delete(frame.id);
      if (frame.error) pending.reject(new Error(frame.error.message ?? JSON.stringify(frame.error)));
      else pending.resolve(frame.result);
      return;
    }
    if (frame.method) this.emit('notification', frame);
  }

  rejectAll(error) {
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }

  async close() {
    this.rejectAll(new Error('transport closed'));
    if (!this.child || this.child.killed) return;
    this.child.kill();
  }
}
