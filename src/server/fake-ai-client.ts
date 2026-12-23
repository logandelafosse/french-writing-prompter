/* eslint-disable @typescript-eslint/no-unused-vars -- fake client ignores AI request params; enable at EOF */
import fs from "node:fs";
import path from "node:path";
import type { z } from "zod";
import { parseJson } from "@/lib/json";
import { AiOutputError } from "@/modules/claude-client/ai-output-error";
import type { ChatCompletionParams } from "@/modules/claude-client/claude-client";
import { eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { dialectNotes, sessions } from "@/db/schema";
import type { E2eScenario } from "./ai-client";

const FIXTURES_DIR = path.join(process.cwd(), "src/test/fixtures/ai");
const EVALUATOR_FIXTURES_DIR = path.join(
  process.cwd(),
  "src/modules/writing-evaluator/__fixtures__",
);

function readFixtureText(name: string): string {
  return fs.readFileSync(path.join(FIXTURES_DIR, name), "utf8");
}

export class FakeAiClient {
  constructor(private readonly scenario: E2eScenario) {}

  chatCompletion(_params: ChatCompletionParams): Promise<string> {
    if (this.scenario === "failure") {
      return Promise.reject(new Error("AI service error"));
    }
    return Promise.resolve(readFixtureText("prompt.valid.txt").trim());
  }

  async chatCompletionJSON<S extends z.ZodType>(
    schema: S,
    params: Omit<ChatCompletionParams, "response_format">,
    schemaName?: string,
  ): Promise<z.infer<S>> {
    if (this.scenario === "failure") {
      return Promise.reject(new Error("AI service error"));
    }

    if (schemaName === "generator") {
      const e2eDir = path.join(process.cwd(), ".e2e");
      if (fs.existsSync(e2eDir)) {
        const system =
          params.messages.find((message) => message.role === "system")
            ?.content ?? "";
        fs.writeFileSync(
          path.join(e2eDir, "last-generator-prompt.txt"),
          system,
        );
      }
    }

    const generatorFixture =
      schemaName === "generator"
        ? this.scenario === "malformed"
          ? "prompt-generator.invalid.json"
          : (await db.select({ id: sessions.id }).from(sessions)).length % 2 ===
              0
            ? "prompt-generator.valid.json"
            : "prompt-generator.swap.json"
        : null;

    const weaknessEvaluated =
      this.scenario === "weakness" && generatorFixture === null
        ? (
            await db
              .select({ id: sessions.id })
              .from(sessions)
              .where(eq(sessions.status, "evaluated"))
          ).length
        : -1;

    const dialectFixture =
      this.scenario === "dialect" && generatorFixture === null
        ? (
            await db
              .select({ id: dialectNotes.id })
              .from(dialectNotes)
              .where(isNull(dialectNotes.deletedAt))
              .limit(1)
          ).length > 0
          ? "ok-dialect-repeat.json"
          : "ok-dialect-check.json"
        : null;

    const fixtureName =
      generatorFixture !== null
        ? generatorFixture
        : this.scenario === "malformed"
          ? "evaluation.invalid.json"
          : this.scenario === "advance"
            ? "evaluation.b2.json"
            : this.scenario === "standard"
              ? "ok-standard-louisiana.json"
              : this.scenario === "weakness"
                ? weaknessEvaluated === 0
                  ? "evaluation.weakness.json"
                  : "evaluation.weakness-repeat.json"
                : this.scenario === "focus"
                  ? "evaluation.focus.json"
                  : dialectFixture !== null
                    ? dialectFixture
                    : "ok-mixed-kinds.json";
    const dir = fixtureName.startsWith("ok-")
      ? EVALUATOR_FIXTURES_DIR
      : FIXTURES_DIR;
    const text = fs.readFileSync(path.join(dir, fixtureName), "utf8");
    const result = parseJson(schema, text);
    if (result.ok) {
      return Promise.resolve(result.value);
    }

    if (result.reason === "invalid_json") {
      return Promise.reject(
        new AiOutputError(
          "invalid_json",
          "AI response was not valid JSON",
          result.cause,
        ),
      );
    }

    return Promise.reject(
      new AiOutputError(
        "schema_mismatch",
        "AI response did not match the expected schema",
        result.cause,
      ),
    );
  }
}
/* eslint-enable @typescript-eslint/no-unused-vars -- fake client ignores AI request params */
