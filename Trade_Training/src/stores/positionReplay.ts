import { minutePages } from '../data/providers';
import type { Bar, MarketDataProvider, Question } from '../data/schema';
import { evaluatePositionPages, type PositionAmendment, type PositionSettings } from '../engines/position';

/** One immutable initial order and a journal of edits made on the visible replay clock. */
export class PositionReplay {
  private amendments: PositionAmendment[] = [];
  private pages = new Map<number, Promise<Bar[]>>();
  private boundaries: Set<number>;
  private closes = new Map<number, number>();
  dirty = false;

  constructor(private provider: Pick<MarketDataProvider, 'minutes'>, private question: Question,
    readonly initial: PositionSettings, private signal?: AbortSignal) {
    this.boundaries = new Set(question.future.slice(0, initial.maxBars).map(bar => bar.end));
  }

  closeAt(cutoff: number) {
    return this.closes.get(cutoff);
  }

  amend(at: number, tp: number, sl: number) {
    const edits = this.amendments.filter(edit => edit.at < at);
    const previous = edits.at(-1) ?? this.initial;
    if (tp !== previous.tp || sl !== previous.sl) edits.push({ at, tp, sl });
    this.amendments = edits;
    this.dirty = true;
  }

  async evaluate(manualExitAt?: number) {
    const until = this.question.future[this.initial.maxBars - 1].end;
    const introEnd = this.question.future[0]?.t === this.question.at
      ? Math.min(this.question.future[0].end, this.question.at + 3 * 60)
      : this.question.at;
    // Only retain observations the replay can visit. A fill may precede the final page by months.
    let last: Readonly<Bar> | undefined;
    // Page boundaries stay fixed across edits. Only pages reached by the evaluator are requested.
    const minutes: MarketDataProvider['minutes'] = (page, end, signal) => {
      const hit = this.pages.get(page.at);
      if (hit) return hit;
      const request = this.provider.minutes(page, end, signal).catch(error => {
        if (this.pages.get(page.at) === request) this.pages.delete(page.at);
        throw error;
      });
      if (this.pages.size >= 8) this.pages.delete(this.pages.keys().next().value!);
      this.pages.set(page.at, request);
      return request;
    };
    const result = await evaluatePositionPages(this.question, this.initial, minutePages({ minutes }, this.question, until, this.signal),
      {
        amendments: this.amendments,
        manualExitAt,
        onObservedMinute: (bar, filledHere) => {
          last = bar;
          if (filledHere || this.boundaries.has(bar.end) || bar.end <= introEnd) {
            this.closes.set(bar.end, bar.c);
          }
        },
      });
    if (last?.end === result.end) this.closes.set(last.end, last.c);
    return result;
  }
}
