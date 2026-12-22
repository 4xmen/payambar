import { nextTick, onMounted, onUnmounted, ref, watch, type Ref } from 'vue';

interface UseContextMenuOptions {
  show: Ref<boolean>;
  x: Ref<number>;
  y: Ref<number>;
  triggerEl?: Ref<HTMLElement | null | undefined>;
  fallbackWidth: number;
  fallbackHeight: number;
  onClose: () => void;
}

export function useContextMenu(options: UseContextMenuOptions) {
  const menuRef = ref<HTMLElement | null>(null);
  const pos = ref({ left: 8, top: 8, origin: 'top right' });

  function updatePosition() {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 768;
    const rect = menuRef.value?.getBoundingClientRect();
    const width = rect && rect.width > 0 ? rect.width : options.fallbackWidth;
    const height = rect && rect.height > 0 ? rect.height : options.fallbackHeight;

    let left = options.x.value;
    let originX: 'left' | 'right' = 'left';
    if (left + width > vw - 8) {
      left = Math.max(8, Math.min(options.x.value - width, vw - width - 8));
      originX = 'right';
    } else {
      left = Math.max(8, left);
    }

    let top = options.y.value;
    let originY: 'top' | 'bottom' = 'top';
    if (top + height > vh - 8) {
      top = Math.max(8, Math.min(options.y.value - height, vh - height - 8));
      originY = 'bottom';
    } else {
      top = Math.max(8, top);
    }

    pos.value = { left, top, origin: `${originY} ${originX}` };
  }

  function getFocusableItems(): HTMLElement[] {
    if (!menuRef.value) return [];
    return Array.from(
      menuRef.value.querySelectorAll<HTMLElement>(
        '[role="menuitem"]:not(:disabled), .reaction-picker-btn:not(:disabled)'
      )
    );
  }

  function focusFirstItem() {
    const items = menuRef.value
      ? Array.from(menuRef.value.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)'))
      : [];
    const target = items[0] || getFocusableItems()[0];
    target?.focus();
  }

  function closeAndRestoreFocus() {
    const trigger = options.triggerEl?.value;
    options.onClose();
    if (trigger && trigger.isConnected) {
      nextTick(() => trigger.focus());
    }
  }

  function onKeydown(event: KeyboardEvent) {
    if (!options.show.value) return;

    if (event.key === 'Escape') {
      event.preventDefault();
      closeAndRestoreFocus();
      return;
    }

    if (event.key === 'Tab') {
      options.onClose();
      return;
    }

    const active = document.activeElement as HTMLElement | null;
    if (active?.classList.contains('reaction-picker-btn') && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      const reactions = Array.from(
        menuRef.value?.querySelectorAll<HTMLElement>('.reaction-picker-btn:not(:disabled)') || []
      );
      if (!reactions.length) return;
      event.preventDefault();
      const idx = reactions.indexOf(active);
      const step = event.key === 'ArrowRight' ? -1 : 1;
      const next = reactions[(idx + step + reactions.length) % reactions.length];
      next?.focus();
      return;
    }

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
      const items = getFocusableItems();
      if (!items.length) return;
      event.preventDefault();
      const idx = active ? items.indexOf(active) : -1;
      if (event.key === 'Home') {
        items[0]?.focus();
      } else if (event.key === 'End') {
        items[items.length - 1]?.focus();
      } else if (event.key === 'ArrowDown') {
        items[(idx + 1) % items.length]?.focus();
      } else {
        items[(idx - 1 + items.length) % items.length]?.focus();
      }
    }
  }

  watch(
    [options.show, options.x, options.y],
    ([isOpen]) => {
      if (!isOpen) return;
      updatePosition();
      nextTick(() => {
        updatePosition();
        focusFirstItem();
      });
    },
    { immediate: true }
  );

  onMounted(() => window.addEventListener('keydown', onKeydown));
  onUnmounted(() => window.removeEventListener('keydown', onKeydown));

  return {
    menuRef,
    pos,
  };
}
