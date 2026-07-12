import { randomUUID } from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import {
  ALLOWED_ORIGINS,
  MCP_BRIDGE_PORT,
  type McpBridgeAction,
  type McpBridgeActions,
  type McpBridgeRequest,
  type McpBridgeResponse,
} from './protocol.js';

interface Pending {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Owns the WebSocket server that DIM (browser) connects to, and brokers
 * request/response pairs between MCP tool handlers and the connected DIM tab.
 */
export class DimBridge {
  private readonly wss: WebSocketServer;
  private dimSocket: WebSocket | null = null;
  private readonly pending = new Map<string, Pending>();
  private listenError: string | undefined;

  constructor() {
    this.wss = new WebSocketServer({ host: '127.0.0.1', port: MCP_BRIDGE_PORT });

    this.wss.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        this.listenError =
          'Port 9130 is already in use — is another Claude Code session already running the DIM MCP server?';
        console.error(`[dim-mcp-server] ${this.listenError}`);
      } else {
        console.error('[dim-mcp-server] WebSocket server error:', err);
      }
    });

    this.wss.on('connection', (socket, request) => {
      const origin = request.headers.origin;
      if (!origin || !ALLOWED_ORIGINS.includes(origin)) {
        console.error(
          `[dim-mcp-server] Rejecting connection from disallowed origin: ${origin ?? '<none>'}`,
        );
        socket.close();
        return;
      }

      if (this.dimSocket && this.dimSocket !== socket) {
        console.error('[dim-mcp-server] Replacing existing DIM connection with a new one.');
        this.dimSocket.close();
      }
      this.dimSocket = socket;
      console.error(`[dim-mcp-server] DIM connected from origin ${origin}.`);

      socket.on('message', (data) => {
        this.handleMessage(data.toString());
      });

      socket.on('close', () => {
        // Only tear down pending requests if the socket that closed is the
        // active one. A socket we already replaced (a refreshed DIM tab) must
        // not reject requests that are now in flight on the new socket.
        if (this.dimSocket === socket) {
          this.dimSocket = null;
          this.rejectAllPending('DIM disconnected mid-request.');
        }
      });

      socket.on('error', (err) => {
        console.error('[dim-mcp-server] DIM socket error:', err);
      });
    });
  }

  private handleMessage(raw: string): void {
    let response: McpBridgeResponse;
    try {
      response = JSON.parse(raw) as McpBridgeResponse;
    } catch (err) {
      console.error('[dim-mcp-server] Failed to parse message from DIM:', err);
      return;
    }

    const pending = this.pending.get(response.id);
    if (!pending) {
      // No matching request (stale/duplicate response) — ignore.
      return;
    }
    this.pending.delete(response.id);
    clearTimeout(pending.timer);

    if (response.error) {
      pending.reject(new Error(response.error));
    } else {
      pending.resolve(response.result);
    }
  }

  private rejectAllPending(message: string): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(message));
    }
    this.pending.clear();
  }

  sendRequest<A extends McpBridgeAction>(
    action: A,
    payload: McpBridgeActions[A]['payload'],
    timeoutMs: number,
  ): Promise<McpBridgeActions[A]['result']> {
    if (!this.dimSocket || this.dimSocket.readyState !== WebSocket.OPEN) {
      const suffix = this.listenError ? ` (${this.listenError})` : '';
      throw new Error(
        'DIM is not connected. Open https://localhost:8080 in your browser (dev build with the MCP bridge enabled) and make sure you are logged in.' +
          suffix,
      );
    }

    const id = randomUUID();
    const request: McpBridgeRequest<A> = { id, action, payload };

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new Error(
            `DIM did not respond within ${Math.round(timeoutMs / 1000)}s (action: ${action}). The operation may still be running in the browser.`,
          ),
        );
      }, timeoutMs);

      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });

      this.dimSocket!.send(JSON.stringify(request));
    });
  }

  connectionStatus(): { connected: boolean; listenError?: string } {
    return {
      connected: this.dimSocket !== null && this.dimSocket.readyState === WebSocket.OPEN,
      listenError: this.listenError,
    };
  }

  close(): void {
    this.rejectAllPending('MCP server is shutting down.');
    if (this.dimSocket) {
      this.dimSocket.close();
      this.dimSocket = null;
    }
    this.wss.close();
  }
}
