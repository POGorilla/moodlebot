const REMEMBERED_IDS = 500;

export interface SavedState {
  /** Messages up to this ID are never answered. Null until the first start. */
  baselineId: number | null;
  handledIds: number[];
  /** Set when the user pauses the bot, so messages written during the pause stay unanswered. */
  skipMissed: boolean;
}

/** Remembers which messages were handled, saved before anything is answered. */
export class MessageLog {
  private readonly store: (state: SavedState) => void;
  private saved: SavedState;
  private handled: Set<number>;

  constructor(saved: SavedState | null, store: (state: SavedState) => void) {
    this.store = store;
    this.saved = saved ?? { baselineId: null, handledIds: [], skipMissed: false };
    this.handled = new Set(this.saved.handledIds);
  }

  get needsBaseline(): boolean {
    return this.saved.baselineId === null || this.saved.skipMissed;
  }

  get baselineId(): number {
    return this.saved.baselineId ?? 0;
  }

  setBaseline(id: number): void {
    this.saved.baselineId = Math.max(id, this.baselineId);
    this.saved.skipMissed = false;
    this.save();
  }

  skipMissedOnNextStart(): void {
    this.saved.skipMissed = true;
    this.save();
  }

  isHandled(id: number): boolean {
    return id <= this.baselineId || this.handled.has(id);
  }

  /** For a question whose answer was cancelled before anything was sent. */
  forget(id: number): void {
    this.handled.delete(id);
    this.save();
  }

  markHandled(...ids: number[]): void {
    for (const id of ids) this.handled.add(id);
    if (this.handled.size > REMEMBERED_IDS) {
      const sorted = [...this.handled].sort((a, b) => a - b);
      const dropped = sorted.slice(0, sorted.length - REMEMBERED_IDS / 2);
      this.saved.baselineId = Math.max(this.baselineId, dropped.at(-1)!);
      this.handled = new Set(sorted.slice(dropped.length));
    }
    this.save();
  }

  private save(): void {
    this.saved.handledIds = [...this.handled];
    this.store(this.saved);
  }
}
