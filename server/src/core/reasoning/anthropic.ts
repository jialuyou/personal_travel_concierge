/**
 * Claude behind the LlmProvider seam. Nothing above this file imports the SDK,
 * so swapping to another model means adding a sibling of this one.
 */

import Anthropic from '@anthropic-ai/sdk';
import { LlmUnavailableError, type CompletionRequest, type LlmProvider } from './llm.js';

export interface AnthropicOptions {
  apiKey: string;
  model: string;
}

export class AnthropicProvider implements LlmProvider {
  readonly id = 'anthropic';
  readonly model: string;
  readonly #client: Anthropic;

  constructor(options: AnthropicOptions) {
    this.model = options.model;
    this.#client = new Anthropic({ apiKey: options.apiKey });
  }

  async complete(request: CompletionRequest, signal?: AbortSignal): Promise<string> {
    try {
      const response = await this.#client.messages.create(
        {
          model: this.model,
          max_tokens: request.maxTokens ?? 512,
          temperature: request.temperature ?? 0.3,
          system: request.system,
          messages: [{ role: 'user', content: request.prompt }],
        },
        signal === undefined ? undefined : { signal },
      );

      return response.content
        .filter((block) => block.type === 'text')
        .map((block) => block.text)
        .join('')
        .trim();
    } catch (error: unknown) {
      throw new LlmUnavailableError(
        this.id,
        error instanceof Error ? error.message : String(error),
        error,
      );
    }
  }
}
