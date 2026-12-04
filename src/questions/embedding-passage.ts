/** Compact plain-text passage formatting for UC-02 embedding inputs without JSON escaping overhead. */
export interface QuestionEmbeddingPassageInput {
  readonly path: string;
  readonly symbol?: string | null;
  readonly heading?: string | null;
  readonly excerpt: string;
}

/** Formats a chunk excerpt with minimal Path/Heading/Symbol headers to preserve the 512-token embedding budget. */
export function formatQuestionEmbeddingPassage(input: QuestionEmbeddingPassageInput): string {
  if (input.heading) return `Path: ${input.path}\nHeading: ${input.heading}\n${input.excerpt}`;
  if (input.symbol) return `Path: ${input.path}\nSymbol: ${input.symbol}\n${input.excerpt}`;
  return `Path: ${input.path}\n${input.excerpt}`;
}
