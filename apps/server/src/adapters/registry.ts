import { ApiAdapter } from './api.js';
import { BrowserAdapter } from './browser.js';
import { DatabaseAdapter } from './database.js';
import { EdiAdapter } from './edi.js';
import { FileAdapter } from './file.js';
import { TransformAdapter } from './transform.js';
import type { AutomationAdapter } from './types.js';

/**
 * Adapter registry — the orchestration engine only knows this registry,
 * never concrete technologies. New adapters (desktop, message queues, SFTP,
 * webhooks…) register here without touching the engine.
 */
export class AdapterRegistry {
  private adapters = new Map<string, AutomationAdapter>();

  register(adapter: AutomationAdapter): void {
    this.adapters.set(adapter.type, adapter);
  }

  get(type: string): AutomationAdapter {
    const adapter = this.adapters.get(type);
    if (!adapter) {
      throw new Error(`No adapter registered for type "${type}"`);
    }
    return adapter;
  }

  has(type: string): boolean {
    return this.adapters.has(type);
  }

  list(): { type: string; operations: string[] }[] {
    return [...this.adapters.values()].map((a) => ({ type: a.type, operations: a.operations() }));
  }
}

export function createDefaultRegistry(): AdapterRegistry {
  const registry = new AdapterRegistry();
  registry.register(new ApiAdapter());
  registry.register(new BrowserAdapter());
  registry.register(new DatabaseAdapter());
  registry.register(new FileAdapter());
  registry.register(new EdiAdapter());
  registry.register(new TransformAdapter());
  return registry;
}

export const defaultRegistry = createDefaultRegistry();
