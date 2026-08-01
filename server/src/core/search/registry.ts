/**
 * The set of award data sources this deployment can actually use.
 *
 * The platform's ability to search is a property of what is registered here,
 * not of any single vendor's credential. Adding an airline scraper or a second
 * aggregator means registering it; nothing downstream changes.
 */

import type { SearchProvider } from './provider.js';

/** A source that exists in the codebase but is not usable in this deployment. */
export interface UnavailableProvider {
  id: string;
  displayName: string;
  /** What an operator would have to do to enable it. */
  reason: string;
}

export interface ProviderStatus {
  id: string;
  displayName: string;
  available: boolean;
  reason?: string;
}

export class ProviderRegistry {
  readonly #providers = new Map<string, SearchProvider>();
  readonly #unavailable: UnavailableProvider[] = [];
  readonly #teardown: (() => Promise<void>)[] = [];

  register(provider: SearchProvider): void {
    if (this.#providers.has(provider.id)) {
      throw new Error(`duplicate search provider id: ${provider.id}`);
    }
    this.#providers.set(provider.id, provider);
  }

  /**
   * Records a source that could not be built. Kept rather than dropped so
   * /health can say "seats-aero: no API key" instead of leaving an operator to
   * wonder why a provider they configured never appears.
   */
  registerUnavailable(entry: UnavailableProvider): void {
    this.#unavailable.push(entry);
  }

  get(id: string): SearchProvider | undefined {
    return this.#providers.get(id);
  }

  list(): SearchProvider[] {
    return [...this.#providers.values()];
  }

  get size(): number {
    return this.#providers.size;
  }

  /** True when at least one source can answer a query. */
  get canSearch(): boolean {
    return this.#providers.size > 0;
  }

  /**
   * Resolves the providers a job should use. An unknown or unavailable id is
   * returned as a problem rather than silently skipped, so a job pinned to a
   * provider that has since been disabled fails loudly instead of quietly
   * searching somewhere the user did not ask for.
   */
  select(ids?: readonly string[]): { providers: SearchProvider[]; problems: string[] } {
    if (ids === undefined || ids.length === 0) {
      return { providers: this.list(), problems: [] };
    }

    const providers: SearchProvider[] = [];
    const problems: string[] = [];
    for (const id of ids) {
      const provider = this.#providers.get(id);
      if (provider === undefined) {
        problems.push(`search provider "${id}" is not available`);
        continue;
      }
      providers.push(provider);
    }
    return { providers, problems };
  }

  /**
   * Registers a resource to release on shutdown, such as the shared browser.
   * Providers share expensive things, so ownership of them sits with the
   * registry rather than with whichever provider happened to create one.
   */
  onClose(release: () => Promise<void>): void {
    this.#teardown.push(release);
  }

  /** Best effort: one stuck resource must not prevent releasing the rest. */
  async close(): Promise<void> {
    await Promise.allSettled(this.#teardown.map((release) => release()));
  }

  /** Everything known about sources in this deployment, for /health and the UI. */
  statuses(): ProviderStatus[] {
    const available = this.list().map(
      (provider): ProviderStatus => ({
        id: provider.id,
        displayName: provider.displayName,
        available: true,
      }),
    );
    const missing = this.#unavailable.map(
      (entry): ProviderStatus => ({
        id: entry.id,
        displayName: entry.displayName,
        available: false,
        reason: entry.reason,
      }),
    );
    return [...available, ...missing];
  }
}
