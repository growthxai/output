/** Payload received by `onHttpRequest()` handlers */
export type HttpRequestEvent = {
  requestId: string;
  method: string;
  url: string;
  status: number | undefined;
  durationMs: number;
  outcome: 'success' | 'error' | 'failure';
  /** Present when `outcome` is `'failure'`. The error serialized to a plain object, keeping `name`, `message`, `stack`, `cause` and other diagnostic fields. */
  error?: { name?: string; message?: string; [key: string]: unknown };
};

/** Payload received by `onHttpCost()` handlers */
export type HttpRequestCostEvent = {
  type: 'http:request:cost';
  requestId: string;
  url: string;
  total: number;
};

export { outputFetch } from './fetch/index.js';
export type { OutputFetch } from './fetch/index.js';
export { HTTPRequestCount } from './fetch/logger.js';
export { createKyClient } from './ky/index.js';

export { addRequestCost, HTTPRequestCost } from './cost.js';

/** Re-export ky library for convenience. */
export * as ky from 'ky';
export * as undici from 'undici';
