import Anthropic from "@anthropic-ai/sdk";
import { config } from "../config.js";
import { HttpError } from "../lib/http.js";

let client: Anthropic | null = null;

export function llm(): Anthropic {
  if (!config.ANTHROPIC_API_KEY) {
    throw new HttpError(503, "The AI service isn't configured. Set ANTHROPIC_API_KEY on the server.", "llm_not_configured");
  }
  client ??= new Anthropic({ apiKey: config.ANTHROPIC_API_KEY, maxRetries: 2 });
  return client;
}

export const llmConfigured = () => Boolean(config.ANTHROPIC_API_KEY);

/**
 * If a safety classifier declines a request, the API retries it on a suitable fallback
 * model inside the same call instead of returning a refusal.
 */
export const FALLBACK_BETA = "server-side-fallback-2026-07-01";

/** Turns SDK errors into messages a user can act on, without leaking internals. */
export function describeLlmError(err: unknown): string {
  if (err instanceof HttpError) return err.message;
  if (err instanceof Anthropic.AuthenticationError) return "The AI service rejected the server's API key.";
  if (err instanceof Anthropic.RateLimitError) return "The AI service is busy right now. Please try again in a moment.";
  if (err instanceof Anthropic.BadRequestError) return "The AI service couldn't process this request.";
  if (err instanceof Anthropic.APIConnectionError) return "Couldn't reach the AI service. Check the server's network connection.";
  if (err instanceof Anthropic.APIError) return "The AI service returned an error. Please try again.";
  return "Something went wrong while generating the answer.";
}
