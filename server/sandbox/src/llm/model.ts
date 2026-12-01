import { recordTokenUsage } from './token-usage.js';
import Anthropic from '@anthropic-ai/sdk';
import { ChatGoogleGenerativeAI } from '@langchain/google-genai';
import { requireAnthropicKey, requireGeminiKey, type LlmConfig } from '../config.js';

type GeminiUsage = {
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
};

function geminiOutputTokens(usage: GeminiUsage | undefined): number | undefined {
  const output = usage?.output_tokens;
  const input = usage?.input_tokens;
  const total = usage?.total_tokens;
  if (typeof input !== 'number' || typeof output !== 'number' || typeof total !== 'number') return output;
  const included = total - input;
  if (Number.isSafeInteger(included) && included >= output) return included;
  return output;
}

export function createAnthropicClient(): Anthropic {
  return new Anthropic({ apiKey: requireAnthropicKey() });
}

export function createGeminiModel(llm: LlmConfig): ChatGoogleGenerativeAI {
  return new ChatGoogleGenerativeAI({
    model: llm.model,
    callbacks: [{
      handleLLMEnd(result) {
        for (const generation of result.generations.flat()) {
          if ('message' in generation) {
            const usage = (generation.message as { usage_metadata?: GeminiUsage }).usage_metadata;
            recordTokenUsage(usage?.input_tokens, geminiOutputTokens(usage));
          }
        }
      },
    }],
    apiKey: requireGeminiKey(),
    // Temperature is deliberately left unset. Gemini 3 defaults to 1.0 and
    // Google reports that lowering it degrades reasoning on complex tasks.
  });
}
