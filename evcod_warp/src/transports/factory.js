import { JsonlProcess } from './jsonl.js';
import { JsonRpcStdioTransport } from './jsonrpc.js';

export class TransportFactory {
  jsonl(command, args, options) {
    return new JsonlProcess(command, args, options);
  }

  jsonRpc(command, args, options) {
    return new JsonRpcStdioTransport(command, args, options);
  }

  codex(command, args, options) {
    return new JsonlProcess(command, args, options);
  }
}
