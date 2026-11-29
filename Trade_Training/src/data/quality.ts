/** The shared provider contract uses these stable bits for normalized bars. */
export const qualityFlags = [
  'incomplete',
  'missing_source_minutes',
  'partial_coverage',
  'gap_before',
  'calendar_unknown',
  'conflicting_timestamp',
  'large_price_jump',
  'negative_price',
  'duplicate_removed',
] as const;
export const seriousFlags = (1 << 0) | (1 << 5) | (1 << 6);
