import { ThunkResult } from 'app/store/types';

export interface LazyMcp {
  start?: () => ThunkResult;
  stop?: () => ThunkResult;
}

const lazyLoaded: LazyMcp = {};

// lazy load the MCP bridge module when needed
export const lazyLoadMcp = async () => {
  const core = await import(/* webpackChunkName: "mcp" */ './async-module');
  // load only once
  if (!lazyLoaded.start) {
    Object.assign(lazyLoaded, {
      ...core.default,
    });
  }
};

// wrapped lazy loaded functions

export const startMcpConnection = () => lazyLoaded.start!();

export const stopMcpConnection = () => lazyLoaded.stop!();
