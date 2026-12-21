import { onBeforeUnmount } from 'vue';
import type { MenuAnchor } from '../types';

export function useLongPress(onLongPress: (anchor: MenuAnchor) => void, delayMs = 480) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let startX = 0;
  let startY = 0;

  function cancel() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function onTouchStart(event: TouchEvent) {
    if (event.touches.length !== 1) return;
    const touch = event.touches[0];
    startX = touch.clientX;
    startY = touch.clientY;
    cancel();
    timer = setTimeout(() => {
      timer = null;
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

  onBeforeUnmount(cancel);

  return {
    onTouchStart,
    onTouchMove,
    cancel,
  };
}
