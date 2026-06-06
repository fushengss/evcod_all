import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';

export class JsonlProcess {
  constructor(command, args, options = {}) {
    this.command = command;
    this.args = args;
    this.options = options;
    this.child = undefined;
  }

  start() {
    this.child = spawn(this.command, this.args, {
      cwd: this.options.cwd,
      env: { ...process.env, ...(this.options.env ?? {}) },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    return this.child;
  }

  writeJson(value) {
    if (!this.child?.stdin?.writable) return;
    this.child.stdin.write(`${JSON.stringify(value)}\n`);
  }

  async *lines() {
    if (!this.child?.stdout) throw new Error('process is not started');
    const rl = createInterface({ input: this.child.stdout, crlfDelay: Infinity });
    for await (const line of rl) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        yield JSON.parse(trimmed);
      } catch {
        yield { type: 'text', text: trimmed };
      }
    }
  }

  async close() {
    if (!this.child || this.child.killed) return;
    this.child.kill();
  }
}
