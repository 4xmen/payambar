import { onBeforeUnmount, shallowRef } from 'vue';
import type { MenuAnchor } from '../types';

export function useLongPress(onLongPress: (anchor: MenuAnchor) => void, delayMs = 460) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let resetTimer: ReturnType<typeof setTimeout> | null = null;
  let startX = 0;
  let startY = 0;
  let firedAt = 0;
  let pendingSuppressClick = false;
  const isPressing = shallowRef(false);

  function cancel() {
    isPressing.value = false;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (pendingSuppressClick && !resetTimer) {
      resetTimer = setTimeout(() => {
        pendingSuppressClick = false;
        resetTimer = null;
      }, 450);
    }
  }

  function onTouchStart(event: TouchEvent) {
    if (event.touches.length !== 1) return;
    const touch = event.touches[0];
    startX = touch.clientX;
    startY = touch.clientY;
    pendingSuppressClick = false;
    if (resetTimer) {
      clearTimeout(resetTimer);
      resetTimer = null;
    }
    cancel();
    isPressing.value = true;
    timer = setTimeout(() => {
      timer = null;
      isPressing.value = false;
      firedAt = Date.now();
      pendingSuppressClick = true;
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(10);
      }
      onLongPress({ x: startX, y: startY });
    }, delayMs);
  }

  function onTouchMove(event: TouchEvent) {
    if (!timer || event.touches.length !== 1) return;
    const touch = event.touches[0];
    if (Math.abs(touch.clientX - startX) > 10 || Math.abs(touch.clientY - startY) > 10) {
      cancel();
    }
  }

  function consumeLongPress(): boolean {
    if (!pendingSuppressClick) return false;
    pendingSuppressClick = false;
    if (resetTimer) {
      clearTimeout(resetTimer);
      resetTimer = null;
    }
    return true;
  }

  function isRecentLongPress(windowMs = 700): boolean {
    return firedAt > 0 && Date.now() - firedAt < windowMs;
  }

  onBeforeUnmount(() => {
    cancel();
    if (resetTimer) {
      clearTimeout(resetTimer);
      resetTimer = null;
    }
  });

  return {
    isPressing,
    onTouchStart,
    onTouchMove,
    cancel,
    consumeLongPress,
    isRecentLongPress,
  };
}
