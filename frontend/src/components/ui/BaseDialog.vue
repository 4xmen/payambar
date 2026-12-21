<script setup lang="ts">
import { computed, onMounted, useTemplateRef, watch } from 'vue';
import { useDialog } from '../../composables/useDialog';

const props = withDefaults(
  defineProps<{
    id?: string;
    isOpen: boolean;
    title?: string;
    subtitle?: string;
    titleId?: string;
    variant?: 'sheet' | 'center';
    dialogClass?: string;
    contentClass?: string;
    footerClass?: string;
    showHeader?: boolean;
  }>(),
  {
    variant: 'sheet',
    showHeader: true,
  }
);

const emit = defineEmits<{
  (e: 'close'): void;
}>();

const dialogRef = useTemplateRef<HTMLDialogElement>('dialogEl');
const {
  isClosing,
  openDialog,
  closeDialog,
  onDialogPointerDown,
  onDialogClick,
} = useDialog(dialogRef);

const resolvedTitleId = computed(
  () => props.titleId || (props.id ? `${props.id}-title` : undefined)
);

function requestClose() {
  closeDialog();
  emit('close');
}

function handleNativeClose() {
  if (props.isOpen) {
    emit('close');
  }
}

onMounted(() => {
  if (props.isOpen) {
    openDialog();
  }
});

watch(
  () => props.isOpen,
  (open) => {
    if (open) {
      openDialog();
    } else {
      closeDialog();
    }
  }
);

defineExpose({
  close: requestClose,
  dialogEl: dialogRef,
});
</script>

<template>
  <dialog
    :id="id"
    ref="dialogEl"
    closedby="any"
    :class="[
      'modal',
      variant === 'center' ? 'is-centered' : '',
      dialogClass,
      { 'modal-closing': isClosing },
    ]"
    :aria-labelledby="resolvedTitleId"
    @cancel.prevent="requestClose"
    @close="handleNativeClose"
    @pointerdown="onDialogPointerDown"
    @click="onDialogClick($event, requestClose)"
  >
    <div :class="[contentClass || 'modal-content']" tabindex="-1">
      <header v-if="showHeader" class="modal-header">
        <slot name="header">
          <div class="modal-heading">
            <h3 :id="resolvedTitleId">{{ title }}</h3>
            <span v-if="subtitle" class="modal-subtitle">{{ subtitle }}</span>
          </div>
        </slot>
        <button type="button" class="close-btn" aria-label="بستن" @click="requestClose">
          <svg class="icon-svg" viewBox="0 0 24 24">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </header>

      <slot />

      <footer v-if="$slots.footer" :class="['modal-footer', footerClass]">
        <slot name="footer" />
      </footer>
    </div>
  </dialog>
</template>
