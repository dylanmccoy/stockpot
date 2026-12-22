/**
 * Server offsets count Unicode code points, and JavaScript strings count UTF-16 units.
 * Never slice a line with those offsets directly.
 */
export const sliceCodePoints = (text: string, start: number, end?: number) =>
  Array.from(text).slice(start, end).join("");
