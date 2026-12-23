import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";
import { AI_EFFORT, AI_MAX_TOKENS } from "@/config/ai";
import { parseJson } from "@/lib/json";
import { getEnv } from "@/server/env";
import { AiOutputError } from "./ai-output-error";

export interface ChatCompletionParams {
  model: string;
  messages: Array<{
    role: "system" | "user" | "assistant";
    content: string;
  }>;
}

type OutputFormat = Anthropic.Beta.Messages.BetaJSONOutputFormat;

// On a refusal the API re-runs the same request on a fallback model it picks.
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

export class ClaudeClient {
  private anthropic: Anthropic | null = null;

  private client(): Anthropic {
    if (!this.anthropic) {
      const { ANTHROPIC_API_KEY } = getEnv();
      this.anthropic = new Anthropic({
        apiKey: ANTHROPIC_API_KEY ?? "",
        // Evaluation JSON can take ~40s; two tries must fit AI_ROUTE_MAX_DURATION.
        maxRetries: 1,
        timeout: 60000,
      });
    }
    return this.anthropic;
  }

  private async complete(
    params: ChatCompletionParams,
    format?: OutputFormat,
  ): Promise<{ text: string; stopReason: string | null }> {
    const system = params.messages
      .filter((message) => message.role === "system")
      .map((message) => message.content)
      .join("\n\n");
    const messages = params.messages.flatMap((message) =>
      message.role === "system"
        ? []
        : [{ role: message.role, content: message.content }],
    );

    try {
      const response = await this.client().beta.messages.create({
        model: params.model,
        max_tokens: AI_MAX_TOKENS,
        ...(system.length > 0 && { system }),
        messages,
        output_config: {
          effort: AI_EFFORT,
          ...(format && { format }),
        },
        betas: [FALLBACK_BETA],
        fallbacks: "default",
      });

      const text = response.content
        .flatMap((block) => (block.type === "text" ? [block.text] : []))
        .join("");
      return { text, stopReason: response.stop_reason };
    } catch {
      throw new Error("AI service error");
    }
  }

  async chatCompletion(params: ChatCompletionParams): Promise<string> {
    const { text, stopReason } = await this.complete(params);
    if (stopReason === "refusal") {
      throw new Error("AI service error");
    }
    return text;
  }

  async chatCompletionJSON<S extends z.ZodType>(
    schema: S,
    params: ChatCompletionParams,
  ): Promise<z.infer<S>> {
    const { type, schema: jsonSchema } = betaZodOutputFormat(schema);
    const { text, stopReason } = await this.complete(params, {
      type,
      schema: jsonSchema,
    });

    if (stopReason === "refusal") {
      throw new Error("AI service error");
    }

    if (stopReason === "schema_enforcement_failed") {
      throw new AiOutputError(
        "schema_mismatch",
        "AI response did not match the expected schema",
        stopReason,
      );
    }

    const result = parseJson(schema, text);
    if (result.ok) {
      return result.value;
    }

    if (result.reason === "invalid_json") {
      throw new AiOutputError(
        "invalid_json",
        "AI response was not valid JSON",
        result.cause,
      );
    }

    throw new AiOutputError(
      "schema_mismatch",
      "AI response did not match the expected schema",
      result.cause,
    );
  }
}
