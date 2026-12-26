export type RepeatMode = 'off' | 'all' | 'one';

/**
 * Index for the next track. Returns -1 when playback should stop at the end.
 */
export function pickNextIndex(options: {
  length: number;
  currentIndex: number;
  shuffle: boolean;
  repeatMode: RepeatMode;
  wrapManual?: boolean;
  random?: () => number;
}): number {
  const { length, currentIndex, shuffle, repeatMode, wrapManual = false, random = Math.random } = options;
  if (length <= 0) return -1;
  if (shuffle && length > 1) {
    let candidate = Math.floor(random() * length) % length;
    if (candidate === currentIndex) candidate = (candidate + 1 + Math.floor(random() * (length - 1))) % length;
    if (candidate === currentIndex) candidate = (currentIndex + 1) % length;
    return candidate;
  }
  if (currentIndex < length - 1) return currentIndex + 1;
  if (repeatMode === 'all' || wrapManual) return 0;
  return -1;
}

export function pickPrevIndex(options: { length: number; currentIndex: number; repeatMode: RepeatMode }): number {
  const { length, currentIndex, repeatMode } = options;
  if (length <= 0) return -1;
  if (currentIndex > 0) return currentIndex - 1;
  return repeatMode === 'all' ? length - 1 : 0;
}

export function insertAfterCurrent(queue: number[], currentIndex: number, trackId: number): number[] {
  const copy = [...queue];
  if (currentIndex < 0 || currentIndex >= copy.length - 1) {
    copy.push(trackId);
    return copy;
  }
  copy.splice(currentIndex + 1, 0, trackId);
  return copy;
}

export function removeQueueItem(
  queue: number[],
  currentIndex: number,
  removeIndex: number,
): { queue: number[]; currentIndex: number; removedCurrent: boolean } {
  if (removeIndex < 0 || removeIndex >= queue.length) return { queue, currentIndex, removedCurrent: false };
  const removedCurrent = removeIndex === currentIndex;
  const next = queue.filter((_, index) => index !== removeIndex);
  if (next.length === 0) return { queue: [], currentIndex: 0, removedCurrent };
  let newIndex = currentIndex;
  if (removedCurrent) newIndex = Math.min(removeIndex, next.length - 1);
  else if (removeIndex < currentIndex) newIndex = currentIndex - 1;
  return { queue: next, currentIndex: newIndex, removedCurrent };
}
