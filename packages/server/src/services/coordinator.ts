import type { LlmService } from "./llm.js";
import type { ModelConfig } from "@lemon/shared";

/**
 * Rules-first coordinator: invoked only at ambiguous decision points
 * (currently: an agent raised a QUESTION and the step config says
 * hitl.onQuestion === "coordinator"). Tries to answer from the ticket
 * context; returns null when a human must decide.
 */
export class CoordinatorService {
  constructor(private llm: LlmService) {}

  async tryAnswerQuestion(
    model: ModelConfig,
    input: { ticketTitle: string; ticketDescription: string; step: string; question: string; context: string },
    workspacePath?: string,
    signal?: AbortSignal
  ): Promise<string | null> {
    const messages: Array<{ role: "system" | "user"; content: string }> = [
      {
        role: "system",
        content:
          "You are the coordinator of a team of AI agents working a software ticket. " +
          "An agent asked a clarifying question. Answer it ONLY if the answer is unambiguously determined by the ticket and context below. " +
          "If the question requires a human decision, preference, or missing information, do not guess.\n" +
          "Respond with EXACTLY one of:\n" +
          "ANSWER: <concise answer the agent should use>\n" +
          "ESCALATE: <one sentence on why a human must decide>",
      },
      {
        role: "user",
        content: `Ticket: ${input.ticketTitle}\n${input.ticketDescription ? `Description: ${input.ticketDescription}\n` : ""}Step: ${input.step}\n\nContext:\n${input.context || "(none)"}\n\nAgent question: ${input.question}`,
      },
    ];
    try {
      const { content } = await this.llm.chat(model, messages, workspacePath, signal);
      const trimmed = content.trim();
      const answerMatch = trimmed.match(/^ANSWER:\s*([\s\S]+)$/i);
      if (answerMatch && answerMatch[1].trim()) return answerMatch[1].trim();
      return null; // ESCALATE or unparseable → human decides
    } catch {
      return null;
    }
  }
}
