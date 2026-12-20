<script setup lang="ts">
import { ref, watch, nextTick, onMounted } from 'vue';
import { useConfirm } from '../../composables/useConfirm';
import { useDialog } from '../../composables/useDialog';

const { state, handleConfirm, handleCancel } = useConfirm();
const dialogRef = ref<HTMLDialogElement | null>(null);
const confirmBtnRef = ref<HTMLButtonElement | null>(null);
const {
  isClosing,
  openDialog,
  closeDialog,
  onDialogPointerDown,
  onDialogClick,
} = useDialog(dialogRef);

onMounted(() => {
  if (state.value.isOpen) {
    openDialog();
    nextTick(() => {
      confirmBtnRef.value?.focus();
    });
  }
});

watch(
  () => state.value.isOpen,
  (open) => {
    if (open) {
      openDialog();
      nextTick(() => {
        confirmBtnRef.value?.focus();
      });
    } else {
      closeDialog();
    }
  }
);

function handleNativeClose() {
  if (state.value.isOpen) {
    handleCancel();
  }
}
</script>

<template>
  <dialog
    id="confirm-modal"
    ref="dialogRef"
    closedby="any"
    :class="['modal confirm-modal-dialog', { 'modal-closing': isClosing }]"
    aria-labelledby="confirm-modal-title"
    @cancel.prevent="handleCancel"
    @close="handleNativeClose"
    @pointerdown="onDialogPointerDown"
    @click="onDialogClick($event, handleCancel)"
  >
    <div class="confirm-modal-card" tabindex="-1">
      <div class="confirm-modal-header">
        <h3 id="confirm-modal-title" class="confirm-modal-title">
          {{ state.title }}
        </h3>
      </div>
      <div class="confirm-modal-body">
        <p class="confirm-modal-message">{{ state.message }}</p>
      </div>
      <div class="confirm-modal-actions">
        <button
          type="button"
          class="btn-cancel"
          @click="handleCancel"
        >
          {{ state.cancelText }}
        </button>
        <button
          ref="confirmBtnRef"
          type="button"
          :class="state.variant === 'danger' ? 'btn-danger-confirm' : 'btn-primary-confirm'"
          @click="handleConfirm"
        >
          {{ state.confirmText }}
        </button>
      </div>
    </div>
  </dialog>
</template>
