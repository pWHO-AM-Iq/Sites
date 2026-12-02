export const SET_LENGTH_LIMITS = { min: 1, max: 1000 } as const;

export interface SetLengths {
  directionSetLength: number;
  positionSetLength: number;
}

export const DEFAULT_SET_LENGTHS: Readonly<SetLengths> = Object.freeze({
  directionSetLength: 5,
  positionSetLength: 3,
});

function validLength(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) &&
    value >= SET_LENGTH_LIMITS.min && value <= SET_LENGTH_LIMITS.max;
}

export function migrateSetLengths(saved: Record<string, unknown>): SetLengths {
  // The previous default was shared by both modes. Other values were explicitly
  // saved by the user and carry forward unless a valid mode-specific value exists.
  const shared = validLength(saved.questionCount) && saved.questionCount !== 10 ? saved.questionCount : undefined;
  return {
    directionSetLength: validLength(saved.directionSetLength)
      ? saved.directionSetLength : shared ?? DEFAULT_SET_LENGTHS.directionSetLength,
    positionSetLength: validLength(saved.positionSetLength)
      ? saved.positionSetLength : shared ?? DEFAULT_SET_LENGTHS.positionSetLength,
  };
}

export function setLength(settings: SetLengths, mode: 'direction' | 'position'): number {
  return mode === 'direction' ? settings.directionSetLength : settings.positionSetLength;
}
