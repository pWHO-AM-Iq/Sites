import type { Instrument, Question, SampleRequest } from '../schema';

/** Uniform choice of a usable instrument, then uniform eligible anchor within it. */
export async function anyInstrument(
  instruments: Instrument[],
  req: SampleRequest,
  choose: (request: SampleRequest, signal?: AbortSignal) => Promise<Question>,
  signal?: AbortSignal,
) {
  const remaining = instruments.filter((item) => {
    const frame = item.frames[req.base];
    return (
      frame &&
      frame.rows >= req.history + req.warmup + req.horizon &&
      frame.start < (req.end ?? Infinity) &&
      frame.end >= (req.start ?? -Infinity)
    );
  });
  let lastError: unknown;
  while (remaining.length) {
    signal?.throwIfAborted();
    const i = Math.floor(Math.random() * remaining.length);
    const [{ symbol }] = remaining.splice(i, 1);
    try {
      return await choose({ ...req, symbol }, signal);
    } catch (error) {
      if (
        typeof error !== 'object' ||
        error === null ||
        !('code' in error) ||
        !['series_unavailable', 'no_eligible_window'].includes(String(error.code))
      )
        throw error;
      lastError = error;
    }
  }
  if (lastError) throw lastError;
  return undefined;
}
