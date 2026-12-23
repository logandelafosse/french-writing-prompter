import { describe, it, expect, vi, beforeEach } from "vitest";
import { z } from "zod";
import { ClaudeClient } from "./claude-client";
import { AiOutputError } from "./ai-output-error";
import { Evaluation } from "@/contracts/evaluation";
import { AI_EFFORT, AI_MAX_TOKENS, AI_MODEL } from "@/config/ai";

type CreateFn = ReturnType<typeof vi.fn>;

function stubCreate(client: ClaudeClient, create: CreateFn) {
  const shell = client as unknown as {
    anthropic: {
      beta: { messages: { create: CreateFn } };
    } | null;
  };
  shell.anthropic = {
    beta: { messages: { create } },
  };
}

function reply(text: string, stopReason = "end_turn") {
  return {
    content: [
      { type: "thinking", thinking: "", signature: "sig" },
      { type: "text", text },
    ],
    stop_reason: stopReason,
  };
}

type SentParams = {
  model: string;
  max_tokens: number;
  system?: string;
  messages: Array<{ role: string; content: string }>;
  output_config: {
    effort: string;
    format?: { type: string; schema: Record<string, unknown> };
  };
  betas: string[];
  fallbacks: unknown;
};

function sentParams(create: CreateFn): SentParams | undefined {
  return create.mock.calls[0]?.[0] as SentParams | undefined;
}

describe("ClaudeClient", () => {
  let client: ClaudeClient;

  beforeEach(() => {
    client = new ClaudeClient();
  });

  it("moves system messages to the system field and sends the rest", async () => {
    const mockCreate = vi
      .fn()
      .mockResolvedValue(reply("Voici un sujet d'écriture..."));
    stubCreate(client, mockCreate);
    const result = await client.chatCompletion({
      model: AI_MODEL,
      messages: [
        { role: "system", content: "You are a French tutor." },
        { role: "user", content: "Generate a prompt." },
      ],
    });
    expect(mockCreate).toHaveBeenCalledWith({
      model: AI_MODEL,
      max_tokens: AI_MAX_TOKENS,
      system: "You are a French tutor.",
      messages: [{ role: "user", content: "Generate a prompt." }],
      output_config: { effort: AI_EFFORT },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    });
    expect(result).toBe("Voici un sujet d'écriture...");
  });

  it("omits system when no system message is given", async () => {
    const mockCreate = vi.fn().mockResolvedValue(reply("ok"));
    stubCreate(client, mockCreate);
    await client.chatCompletion({
      model: AI_MODEL,
      messages: [{ role: "user", content: "test" }],
    });
    expect(sentParams(mockCreate)).not.toHaveProperty("system");
  });

  it("throws a structured error on API failure", async () => {
    const mockCreate = vi.fn().mockRejectedValue(new Error("Network error"));
    stubCreate(client, mockCreate);
    await expect(
      client.chatCompletion({
        model: AI_MODEL,
        messages: [{ role: "user", content: "test" }],
      }),
    ).rejects.toThrow("AI service error");
  });

  it("throws the service error when the model refuses", async () => {
    const mockCreate = vi.fn().mockResolvedValue(reply("", "refusal"));
    stubCreate(client, mockCreate);
    await expect(
      client.chatCompletionJSON(z.object({ score: z.number() }), {
        model: AI_MODEL,
        messages: [{ role: "user", content: "test" }],
      }),
    ).rejects.toThrow("AI service error");
  });

  it("returns parsed JSON when the response matches the schema", async () => {
    const body = { score: 5, feedback: "Good work!" };
    const mockCreate = vi.fn().mockResolvedValue(reply(JSON.stringify(body)));
    stubCreate(client, mockCreate);
    const schema = z.object({ score: z.number(), feedback: z.string() });
    const result = await client.chatCompletionJSON(schema, {
      model: AI_MODEL,
      messages: [{ role: "user", content: "Evaluate this." }],
    });
    expect(result).toEqual(body);
  });

  it("sends a json_schema output format built from the schema", async () => {
    const mockCreate = vi
      .fn()
      .mockResolvedValue(reply(JSON.stringify({ score: 1, feedback: "x" })));
    stubCreate(client, mockCreate);
    const schema = z.object({ score: z.number(), feedback: z.string() });
    await client.chatCompletionJSON(schema, {
      model: AI_MODEL,
      messages: [{ role: "user", content: "Evaluate this." }],
    });
    const format = sentParams(mockCreate)?.output_config.format;
    expect(format?.type).toBe("json_schema");
    expect(format?.schema).toMatchObject({
      type: "object",
      required: ["score", "feedback"],
    });
    expect(format).not.toHaveProperty("parse");
  });

  it("throws AiOutputError schema_mismatch when schema enforcement fails", async () => {
    const mockCreate = vi
      .fn()
      .mockResolvedValue(reply("{}", "schema_enforcement_failed"));
    stubCreate(client, mockCreate);
    await expect(
      client.chatCompletionJSON(Evaluation, {
        model: AI_MODEL,
        messages: [{ role: "user", content: "test" }],
      }),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(AiOutputError);
      const aiError = error as AiOutputError;
      expect(aiError.code).toBe("schema_mismatch");
      return true;
    });
  });

  it("throws AiOutputError invalid_json with cause for non-JSON text", async () => {
    const mockCreate = vi.fn().mockResolvedValue(reply("not json"));
    stubCreate(client, mockCreate);
    await expect(
      client.chatCompletionJSON(Evaluation, {
        model: AI_MODEL,
        messages: [{ role: "user", content: "test" }],
      }),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(AiOutputError);
      const aiError = error as AiOutputError;
      expect(aiError.code).toBe("invalid_json");
      expect(aiError.cause).toBeDefined();
      return true;
    });
  });

  it("throws AiOutputError schema_mismatch with cause when overall_cefr is missing", async () => {
    const mockCreate = vi.fn().mockResolvedValue(reply('{"score": 5}'));
    stubCreate(client, mockCreate);
    await expect(
      client.chatCompletionJSON(Evaluation, {
        model: AI_MODEL,
        messages: [{ role: "user", content: "test" }],
      }),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(AiOutputError);
      const aiError = error as AiOutputError;
      expect(aiError.code).toBe("schema_mismatch");
      expect(aiError.cause).toBeDefined();
      return true;
    });
  });
});
