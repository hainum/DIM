// async module
import { t } from 'app/i18next-t';
import { showNotification } from 'app/notifications/notifications';
import { DimThunkDispatch, RootState, ThunkResult } from 'app/store/types';
import { errorMessage } from 'app/utils/errors';
import { infoLog } from 'app/utils/log';
import { McpBridgeRequest } from './interfaces';
import { handleMcpMessage } from './msg-handlers';

const TAG = 'mcp';

let websocket: WebSocket | null = null;
let stopped = false;
let wasConnected = false;

function isPreflightReady(state: RootState) {
  return Boolean(
    state.dimApi.globalSettingsLoaded &&
    state.manifest.destiny2CoreSettings &&
    state.inventory.profileResponse?.profileProgression,
  );
}

// stop the websocket's connection with the local MCP server instance
function stop(): ThunkResult {
  return async () => {
    stopped = true;
    websocket?.close();
    websocket = null;
  };
}

// start the websocket's connection with the local MCP server instance
function start(): ThunkResult {
  return async (dispatch, getState) => {
    stopped = false;

    const initWS = () => {
      if (stopped) {
        return;
      }

      const state = getState();

      // if settings/manifest/profile are not loaded retry after 1s
      if (!isPreflightReady(state)) {
        window.setTimeout(initWS, 1000);
        return;
      }

      // close any existing connection before opening a new one
      if (websocket && websocket.readyState !== WebSocket.CLOSED) {
        websocket.close();
      }

      websocket = new WebSocket('ws://localhost:9130');

      websocket.onopen = () => {
        if (!wasConnected) {
          wasConnected = true;
          infoLog(TAG, 'Connected to MCP bridge');
          showNotification({
            title: 'DIM',
            body: t('McpBridge.Connected'),
            type: 'info',
          });
        }
      };

      websocket.onclose = () => {
        wasConnected = false;
        // the MCP server may simply not be running - stay quiet and retry
        if (!stopped) {
          window.setTimeout(initWS, 2500);
        }
      };

      websocket.onerror = () => websocket?.close();

      websocket.onmessage = ({ data }) => {
        void handleIncomingMessage(dispatch, data as string);
      };
    };

    initWS();
  };
}

async function handleIncomingMessage(dispatch: DimThunkDispatch, data: string) {
  let msg: McpBridgeRequest;
  try {
    msg = JSON.parse(data) as McpBridgeRequest;
  } catch (e) {
    infoLog(TAG, 'Failed to parse MCP bridge message', e);
    return;
  }

  try {
    const result = await dispatch(handleMcpMessage(msg));
    send({ id: msg.id, result });
  } catch (e) {
    send({ id: msg.id, error: errorMessage(e) });
  }
}

function send(response: { id: string; result?: unknown; error?: string }) {
  if (websocket?.readyState === WebSocket.OPEN) {
    websocket.send(JSON.stringify(response));
  }
}

// async module loaded in ./mcp.ts using lazy import
export default {
  start,
  stop,
};
