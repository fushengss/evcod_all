import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, watch } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { homedir, platform } from 'node:os';
import { normalizeClaudeTranscriptLine } from './normalizer.js';

// Generic wrapper for agents that run native interactive CLIs (claude, codex,
// gemini, qwen). Spawns the agent's own TUI in the pane terminal (stdio inherit)
// and mirrors its conversation by tailing its session transcript. Chat prompts are
// injected by typing into the pane PTY via core.inputPane().
//
// This preserves the agent's real interface — opencode got its own controller
// because it's a server/client app with a documented session API; these agents
// are pure CLIs whose only durable state is their transcript file.

export class NativeAgentController {
  constructor({ core, conversationId, paneId, agentType, projectPath }) {
    this.core = core;
    this.conversationId = conversationId;
    this.paneId = paneId;
    this.agentType = agentType;
    this.projectPath = projectPath;
    this.scheduledTurns = new Set();
    this.emitted = new Map(); // partKey → true (dedup within this controller lifetime)
    this.lastKnownSize = 0; // transcript file size cursor for tail-like reading
  }

  // Spawn the agent's native CLI in the pane terminal. The agent takes over stdio
  // and shows its real TUI; this controller forks off into background mirroring.
  async start() {
    const agentConfig = getAgentConfig(this.agentType, this.projectPath);
    if (!agentConfig) throw new Error(`Unknown agent type: ${this.agentType}`);

    this.transcriptDir = agentConfig.transcriptDir;
    this.parseTranscriptLine = agentConfig.parseTranscriptLine || normalizeClaudeTranscriptLine;

    // Snapshot existing files before spawning, so we can detect the new session file.
    const beforeSpawn = new Set();
    if (existsSync(this.transcriptDir)) {
      require('node:fs')
        .readdirSync(this.transcriptDir)
        .filter((f) => f.endsWith('.jsonl'))
        .forEach((f) => beforeSpawn.add(f));
    }

    // Spawn the agent with stdio:'inherit' so its TUI renders in the pane.
    const proc = spawn(agentConfig.command, agentConfig.args, {
      cwd: this.projectPath,
      stdio: 'inherit',
      env: { ...process.env, ...agentConfig.env },
      shell: platform() === 'win32',
    });

    proc.on('error', (err) => console.error(`[native-agent] ${this.agentType} spawn error:`, err));
    proc.on('exit', (code) => console.error(`[native-agent] ${this.agentType} exited with code ${code}`));

    // Poll the transcript dir to discover the session file the CLI just created.
    // Claude creates <uuid>.jsonl within ~1-2s of startup.
    this.transcriptPath = await this.#discoverTranscript(beforeSpawn, 15);
    if (!this.transcriptPath) {
      console.error(`[native-agent] ${this.agentType} transcript not found after 15s`);
      this.transcriptPath = join(this.transcriptDir, 'fallback.jsonl'); // avoid crash, but won't mirror
    }

    return { agentType: this.agentType, transcriptPath: this.transcriptPath };
  }

  // Poll the transcript directory for a new .jsonl file that appeared after spawn.
  async #discoverTranscript(beforeSpawn, maxWaitSec) {
    const deadline = Date.now() + maxWaitSec * 1000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 800));
      if (!existsSync(this.transcriptDir)) continue;
      const files = require('node:fs')
        .readdirSync(this.transcriptDir)
        .filter((f) => f.endsWith('.jsonl') && !beforeSpawn.has(f))
        .map((f) => ({ name: f, mtime: statSync(join(this.transcriptDir, f)).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime);
      if (files[0]) return join(this.transcriptDir, files[0].name);
    }
    return null;
  }

  subscribe() {
    return this.core.subscribe((event) => void this.#handleEvent(event));
  }

  async catchUpPending() {
    const messages = await this.core.listMessages(this.conversationId).catch(() => []);
    let pending;
    for (const message of messages) {
      if (message.role === 'user') pending = message;
      else if (message.role === 'assistant') pending = undefined;
    }
    if (pending) {
      const turnId = String(pending.turnId ?? pending.id ?? '');
      if (turnId && !this.scheduledTurns.has(turnId)) {
        this.scheduledTurns.add(turnId);
        await this.promptFromChat(String(pending.content ?? ''), turnId, pending.source ?? 'web');
      }
    }
  }

  async #handleEvent(event) {
    if (event.conversationId !== this.conversationId) return;
    if (event.type === 'turn.requested') {
      const turnId = String(event.turnId ?? '');
      if (turnId && !this.scheduledTurns.has(turnId)) {
        this.scheduledTurns.add(turnId);
        await this.promptFromChat(event.prompt ?? '', turnId, event.source ?? 'web');
      }
    }
  }

  // Inject a chat prompt into the pane by typing it into the native agent's stdin.
  // For Claude: type the prompt + Enter. For others: TBD per agent (some may need
  // a command prefix or special key sequence to enter chat mode).
  async promptFromChat(prompt, turnId, source) {
    if (!prompt.trim()) return;
    // Type the prompt followed by Enter. The agent CLI echoes it and processes it.
    await this.core.inputPane(this.paneId, `${prompt}\n`);
    // The agent writes to its transcript; runMirror picks it up and syncs to chat.
  }

  // Mirror the agent's transcript into the evcod conversation. Tail the file and
  // parse new lines, emitting them as assistant messages. Runs continuously until
  // the wrapper exits or the pane is closed.
  async runMirror() {
    while (true) {
      await new Promise((r) => setTimeout(r, 1200));
      if (!existsSync(this.transcriptPath)) continue;
      await this.#syncTranscript();
    }
  }

  async #syncTranscript() {
    try {
      const stat = statSync(this.transcriptPath);
      if (stat.size <= this.lastKnownSize) return; // no new data

      const fullText = readFileSync(this.transcriptPath, 'utf8');
      const lines = fullText.slice(this.lastKnownSize).split('\n').filter(Boolean);
      this.lastKnownSize = stat.size;

      for (const raw of lines) {
        let parsed;
        try {
          parsed = JSON.parse(raw);
        } catch {
          continue;
        }
        const messages = this.parseTranscriptLine(parsed);
        for (const message of messages) {
          // Dedup by a simple content hash (kind + first 60 chars of content/name)
          const partKey = `${message.kind}:${String(message.content ?? message.name ?? '').slice(0, 60)}`;
          if (this.emitted.has(partKey)) continue;
          this.emitted.set(partKey, true);
          await this.#emitMessage(message);
        }
      }
    } catch (err) {
      // Transcript file may be locked by the agent or mid-write — retry next tick.
    }
  }

  async #emitMessage(message) {
    await this.core.sendDelta(this.conversationId, {
      role: 'assistant',
      ...message,
    });
  }
}

// Agent-specific config: command, args, transcript directory, parser.
function getAgentConfig(agentType, projectPath) {
  const home = homedir();
  const encodedPath = encodeProjectPath(projectPath);

  switch (agentType) {
    case 'claude': {
      // Claude Code transcripts: ~/.claude/projects/<encoded-cwd>/<sessionId>.jsonl
      const transcriptDir = join(home, '.claude', 'projects', encodedPath);
      mkdirSync(transcriptDir, { recursive: true });
      return {
        command: 'claude',
        args: ['--dangerously-skip-permissions', '--add-dir', projectPath],
        transcriptDir,
        parseTranscriptLine: normalizeClaudeTranscriptLine,
        env: {},
      };
    }

    case 'codex': {
      // Codex: ~/.codex/sessions/<date>/rollout-<n>.json (dated rollout files)
      const transcriptDir = join(home, '.codex', 'sessions');
      mkdirSync(transcriptDir, { recursive: true });
      return {
        command: 'codex',
        args: [],
        transcriptDir,
        parseTranscriptLine: (line) => [], // TODO: codex transcript parser
        env: {},
      };
    }

    case 'gemini': {
      // Gemini: ~/.gemini/sessions/<encoded-cwd>/<sessionId>.jsonl (assumed)
      const transcriptDir = join(home, '.gemini', 'sessions', encodedPath);
      mkdirSync(transcriptDir, { recursive: true });
      return {
        command: 'gemini',
        args: [],
        transcriptDir,
        parseTranscriptLine: (line) => [], // TODO: gemini transcript parser
        env: {},
      };
    }

    case 'qwen': {
      // Qwen: ~/.qwen/projects/<encoded-cwd>/<sessionId>.jsonl (mirrors claude structure)
      const transcriptDir = join(home, '.qwen', 'projects', encodedPath);
      mkdirSync(transcriptDir, { recursive: true });
      return {
        command: 'qwen',
        args: [],
        transcriptDir,
        parseTranscriptLine: (line) => [], // TODO: qwen transcript parser
        env: {},
      };
    }

    default:
      return null;
  }
}

// Encode project path for agent transcript dirs the way Claude Code does:
// every non-alphanumeric character (drive colon, slashes, dots, underscores)
// becomes a single dash. e.g. C:\foo_bar\.tmp\x → C--foo-bar--tmp-x
function encodeProjectPath(path) {
  return resolve(path).replace(/[^a-zA-Z0-9]/g, '-');
}
