/**
 * The reasoning seam. Claude, GPT, Gemini, and local models are all just
 * implementations; swapping one must not touch ranking or notification.
 *
 * Reasoning is deliberately downstream of scoring: the deterministic engine
 * decides *what* is worth surfacing, and the model explains *why*. That keeps
 * valuations reproducible and testable, and keeps a model outage from silently
 * changing which alerts fire.
 */

export interface CompletionRequest {
  system: string;
  prompt: string;
  maxTokens?: number;
  temperature?: number;
}

export interface LlmProvider {
  /** Stable identifier, e.g. "anthropic". */
  readonly id: string;
  /** Concrete model, recorded on notifications for provenance. */
  readonly model: string;
  complete(request: CompletionRequest, signal?: AbortSignal): Promise<string>;
}

export class LlmUnavailableError extends Error {
  constructor(
    readonly provider: string,
    message: string,
    cause?: unknown,
  ) {
    super(message, { cause });
    this.name = 'LlmUnavailableError';
  }
}
