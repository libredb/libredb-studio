/** What the model is sent for a question: the person's own words, and behind them the day (`calendarNote`), whichever it is. */
export const sentQuestion = (question: string): RegExp =>
  new RegExp(
    `^${question.replace(/[$()*+.?[\\\]^{|}]/g, "\\$&")}\\n\\n\\(Today is [A-Z][a-z]+day, \\d{4}-\\d{2}-\\d{2}\\.\\)$`,
  );
