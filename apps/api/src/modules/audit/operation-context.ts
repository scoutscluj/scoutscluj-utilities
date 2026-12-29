import { AsyncLocalStorage } from 'node:async_hooks';

// Keep correlation server-side, including across nested domain transactions.
export const operationContext = new AsyncLocalStorage<{
  mcpOperationId: string;
}>();
