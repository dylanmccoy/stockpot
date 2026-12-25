/** What stock covers of an ingredient line, in a diagram and in prose. */
export const StockLine = ({ words }: { words: string }) => (
  <span className="reading-stock">{words}</span>
);
