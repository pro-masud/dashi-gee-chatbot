'use client';

import { useEffect } from 'react';

let lockCount = 0;
let overflowBeforeLock = '';

/**
 * Stops the page behind a menu, drawer or dialog from scrolling.
 *
 * The lock goes on <html>, never on <body>: the page sets `overflow-x: clip` on both,
 * so `overflow: hidden` on <body> turns it into a scroll container. That detaches the
 * sticky header (the open mobile menu then sits off-screen) without locking anything.
 */
export function useScrollLock(locked: boolean): void {
  useEffect(() => {
    if (!locked) return;
    const root = document.documentElement;
    // Counted, so closing one overlay does not unlock the page under another.
    if (lockCount === 0) {
      overflowBeforeLock = root.style.overflow;
      root.style.overflow = 'hidden';
    }
    lockCount += 1;
    return () => {
      lockCount -= 1;
      if (lockCount === 0) root.style.overflow = overflowBeforeLock;
    };
  }, [locked]);
}
