import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { CoreBridge } from './core-bridge.js';
import { SessionController } from './session-controller.js';
import { OpencodeTuiController } from './opencode-tui.js';
import { NativeAgentController } from './native-agent.js';
import { createDefaultRegistry } from './backends/index.js';

export async function runCli(argv) {
  const registry = createDefaultRegistry();
  const options = parseArgs(argv);
  if (options.help) {
    printHelp(registry);
    return;
  }
  if (options.list) {
    console.log(registry.list().join('\n'));
    return;
  }
  const agentType = options.agentType ?? 'fake';
  const core = new CoreBridge({
    coreUrl: options.coreUrl ?? process.env.EVCOD_CORE_URL,
    apiKey: options.apiKey ?? process.env.EVCOD_API_KEY,
  });

  // All real agents (claude, codex, gemini, qwen, opencode) now run their native
  // interface in the pane terminal and mirror their conversation to the web chat.
  // Only 'fake' (test fixture) keeps the old readline scheme.
  const NATIVE_AGENTS = ['claude', 'codex', 'gemini', 'qwen', 'opencode'];
  if (NATIVE_AGENTS.includes(agentType) && options.terminal && !options.prompt) {
    if (agentType === 'opencode') {
      await runOpencodeTui(core, options);
    } else {
      await runNativeAgent(core, agentType, options);
    }
    return;
  }

  // Fallback: the old readline scheme (kept for 'fake' and non-terminal modes).
  const backend = registry.create(agentType);
  const controller = new SessionController({
    core,
    backend,
    agentType,
    conversationId: options.conversationId,
    paneId: options.paneId ?? process.env.EVCOD_PANE_ID,
    projectId: options.projectId,
    passthroughArgs: options.passthrough,
    terminalMode: options.terminal,
  });
  await controller.start();
  const socket = controller.subscribe();
  await waitForSocketOpen(socket);
  console.error(`evcod-warp ${agentType} bound to conversation ${controller.conversationId}`);
  if (options.prompt) {
    await controller.promptFromTerminal(options.prompt);
    await controller.stop();
    return;
  }
  if (options.terminal) {
    await runTerminalLoop(controller);
    return;
  }
}

// Run the opencode native TUI in the pane while mirroring its session into the
// evcod web chat. The TUI child inherits this terminal, so the user sees
// opencode's own interface; this process stays alive to mirror + forward prompts.
async function runOpencodeTui(core, options) {
  const controller = new OpencodeTuiController({
    core,
    conversationId: options.conversationId,
    paneId: options.paneId ?? process.env.EVCOD_PANE_ID,
    projectId: options.projectId,
    cwd: process.cwd(),
    model: parseModel(options.model),
  });
  const { url, sessionId } = await controller.start();
  const socket = controller.subscribe();
  await waitForSocketOpen(socket);
  console.error(`evcod-warp opencode bound to conversation ${controller.conversationId} (server ${url}, session ${sessionId})`);

  // Process any prompt that arrived before our relay socket opened, then mirror
  // ongoing work in the background so chat reflects TUI-driven turns too.
  void controller.catchUpPending();
  const mirror = controller.runMirror();

  const command = process.env.OPENCODE_BIN ?? 'opencode';
  const tui = spawn(command, ['attach', url, '--session', sessionId, '--dir', process.cwd()], {
    stdio: 'inherit',
    env: process.env,
  });
  controller.tuiProc = tui;

  await new Promise((resolve) => {
    tui.on('exit', resolve);
    tui.on('error', (error) => {
      console.error(`opencode attach failed: ${error instanceof Error ? error.message : String(error)}`);
      resolve();
    });
  });
  await controller.stop();
  await mirror.catch(() => undefined);
}

export async function runNativeAgent(core, agentType, options) {
  const controller = new NativeAgentController({
    core,
    conversationId: options.conversationId,
    paneId: options.paneId ?? process.env.EVCOD_PANE_ID,
    agentType,
    projectPath: options.projectPath ?? process.cwd(),
    model: options.model,
    permissionMode: options.permissionMode,
    passthroughArgs: options.passthrough,
    homeDir: options.homeDir,
    env: options.env ?? process.env,
    spawnImpl: options.spawnImpl,
  });
  const { transcriptPath } = await controller.start({ waitForTranscript: false });
  const socket = controller.subscribe();
  await waitForSocketOpen(socket);
  console.error(`evcod-warp ${agentType} bound to conversation ${controller.conversationId} (transcript: ${transcriptPath ?? 'discovering'})`);
  // Catch up pending, then mirror in background (the native CLI owns stdio).
  void controller.catchUpPending();
  await controller.runMirror();
}

function parseModel(value) {
  if (!value) return undefined;
  const slash = value.indexOf('/');
  if (slash < 0) return undefined;
  return { providerID: value.slice(0, slash), modelID: value.slice(slash + 1) };
}

function waitForSocketOpen(socket) {
  if (!socket || socket.readyState === 1) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out opening CORE relay websocket')), 5000);
    socket.addEventListener(
      'open',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
    socket.addEventListener(
      'error',
      () => {
        clearTimeout(timer);
        reject(new Error('failed to open CORE relay websocket'));
      },
      { once: true },
    );
  });
}

function parseArgs(argv) {
  const out = { passthrough: [] };
  const rest = [...argv];
  if (rest[0] && !rest[0].startsWith('-')) out.agentType = rest.shift();
  while (rest.length) {
    const arg = rest.shift();
    switch (arg) {
      case '--help':
      case '-h':
        out.help = true;
        break;
      case '--list':
        out.list = true;
        break;
      case '--core':
        out.coreUrl = rest.shift();
        break;
      case '--api-key':
        out.apiKey = rest.shift();
        break;
      case '--conversation':
        out.conversationId = rest.shift();
        break;
      case '--project':
        out.projectId = rest.shift();
        break;
      case '--pane':
        out.paneId = rest.shift();
        break;
      case '--model':
        out.model = rest.shift();
        break;
      case '--permission-mode':
        out.permissionMode = rest.shift();
        break;
      case '--prompt':
        out.prompt = rest.shift() ?? '';
        break;
      case '--terminal':
        out.terminal = true;
        break;
      default:
        out.passthrough.push(arg);
        break;
    }
  }
  return out;
}

async function runTerminalLoop(controller) {
  const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: 'evcod> ' });
  rl.prompt();
  for await (const line of rl) {
    const prompt = line.trim();
    if (prompt === '/exit' || prompt === '/quit') break;
    if (prompt) await controller.promptFromTerminal(prompt);
    rl.prompt();
  }
  await controller.stop();
}

function printHelp(registry) {
  console.log(`evcod-warp <agent> [options]

Agents: ${registry.list().join(', ')}

Options:
  --core <url>             CORE base URL
  --api-key <key>          CORE API key
  --conversation <id>      Bind existing conversation
  --project <id>           Create conversation under project
  --pane <id>              Bind terminal pane
  --model <model>          Model id. OpenCode accepts provider/model.
  --permission-mode <mode> Permission mode: full-access, ask-first, read-only
  --prompt <text>          Send one prompt and exit
  --terminal               Read prompts from stdin
  --list                   List agents
`);
}
