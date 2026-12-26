import { describe, expect, it } from 'vitest';
import { insertAfterCurrent, pickNextIndex, pickPrevIndex, removeQueueItem } from './queue';

describe('pickNextIndex', () => {
  it('returns -1 for an empty queue', () => {
    expect(pickNextIndex({ length: 0, currentIndex: 0, shuffle: false, repeatMode: 'off' })).toBe(-1);
  });

  it('advances sequentially', () => {
    expect(pickNextIndex({ length: 3, currentIndex: 0, shuffle: false, repeatMode: 'off' })).toBe(1);
    expect(pickNextIndex({ length: 3, currentIndex: 1, shuffle: false, repeatMode: 'all' })).toBe(2);
  });

  it('stops at the end unless repeat-all or a manual wrap is requested', () => {
    expect(pickNextIndex({ length: 3, currentIndex: 2, shuffle: false, repeatMode: 'off' })).toBe(-1);
    expect(pickNextIndex({ length: 3, currentIndex: 2, shuffle: false, repeatMode: 'one' })).toBe(-1);
    expect(pickNextIndex({ length: 3, currentIndex: 2, shuffle: false, repeatMode: 'all' })).toBe(0);
    expect(pickNextIndex({ length: 3, currentIndex: 2, shuffle: false, repeatMode: 'off', wrapManual: true })).toBe(0);
  });

  it('never shuffles onto the current track when other tracks exist', () => {
    for (const value of [0, 0.25, 0.5, 0.75, 0.999999]) {
      for (const currentIndex of [0, 1, 2]) {
        const next = pickNextIndex({ length: 3, currentIndex, shuffle: true, repeatMode: 'off', random: () => value });
        expect(next).toBeGreaterThanOrEqual(0);
        expect(next).toBeLessThan(3);
        expect(next).not.toBe(currentIndex);
      }
    }
  });

  it('returns the only track when the queue has a single item', () => {
    expect(pickNextIndex({ length: 1, currentIndex: 0, shuffle: true, repeatMode: 'all', random: () => 0 })).toBe(0);
  });
});

describe('pickPrevIndex', () => {
  it('moves back, wrapping only when repeating the whole queue', () => {
    expect(pickPrevIndex({ length: 0, currentIndex: 0, repeatMode: 'all' })).toBe(-1);
    expect(pickPrevIndex({ length: 3, currentIndex: 2, repeatMode: 'off' })).toBe(1);
    expect(pickPrevIndex({ length: 3, currentIndex: 0, repeatMode: 'off' })).toBe(0);
    expect(pickPrevIndex({ length: 3, currentIndex: 0, repeatMode: 'all' })).toBe(2);
    expect(pickPrevIndex({ length: 3, currentIndex: 0, repeatMode: 'one' })).toBe(0);
  });
});

describe('insertAfterCurrent', () => {
  it('inserts immediately after the current track', () => {
    expect(insertAfterCurrent([1, 2, 3], 0, 9)).toEqual([1, 9, 2, 3]);
    expect(insertAfterCurrent([1, 2, 3], 1, 9)).toEqual([1, 2, 9, 3]);
  });

  it('appends when the current track is last or nothing is loaded', () => {
    expect(insertAfterCurrent([1, 2, 3], 2, 9)).toEqual([1, 2, 3, 9]);
    expect(insertAfterCurrent([1, 2, 3], -1, 9)).toEqual([1, 2, 3, 9]);
    expect(insertAfterCurrent([], 0, 9)).toEqual([9]);
  });

  it('does not mutate the input queue', () => {
    const queue = [1, 2, 3];
    insertAfterCurrent(queue, 0, 9);
    expect(queue).toEqual([1, 2, 3]);
  });
});

describe('removeQueueItem', () => {
  it('keeps the current index stable when removing an earlier item', () => {
    expect(removeQueueItem([1, 2, 3, 4], 2, 0)).toEqual({ queue: [2, 3, 4], currentIndex: 1, removedCurrent: false });
  });

  it('keeps the current index when removing a later item', () => {
    expect(removeQueueItem([1, 2, 3, 4], 1, 3)).toEqual({ queue: [1, 2, 3], currentIndex: 1, removedCurrent: false });
  });

  it('moves to the next item when the current item is removed', () => {
    expect(removeQueueItem([1, 2, 3], 1, 1)).toEqual({ queue: [1, 3], currentIndex: 1, removedCurrent: true });
  });

  it('clamps to the new end when the last item is removed while current', () => {
    expect(removeQueueItem([1, 2, 3], 2, 2)).toEqual({ queue: [1, 2], currentIndex: 1, removedCurrent: true });
  });

  it('returns an empty queue when the last remaining item is removed', () => {
    expect(removeQueueItem([1], 0, 0)).toEqual({ queue: [], currentIndex: 0, removedCurrent: true });
  });

  it('ignores out-of-range indices', () => {
    const queue = [1, 2];
    expect(removeQueueItem(queue, 0, 5)).toEqual({ queue, currentIndex: 0, removedCurrent: false });
    expect(removeQueueItem(queue, 0, -1)).toEqual({ queue, currentIndex: 0, removedCurrent: false });
  });
});
