import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { DimBridge } from './bridge.js';
import { registerTools } from './tools.js';

// CRITICAL: stdout is the MCP JSON-RPC channel. Never console.log — all
// diagnostics go to stderr via console.error.
console.error('[dim-mcp-server] Starting DIM MCP bridge server...');

const bridge = new DimBridge();
const server = new McpServer({ name: 'dim', version: '0.1.0' });

registerTools(server, bridge);

const transport = new StdioServerTransport();

let shuttingDown = false;
function shutdown(reason: string): void {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  console.error(`[dim-mcp-server] Shutting down (${reason}).`);
  bridge.close();
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
transport.onclose = () => shutdown('transport closed');

await server.connect(transport);
console.error('[dim-mcp-server] MCP server connected over stdio; DIM bridge listening on 127.0.0.1:9130.');
