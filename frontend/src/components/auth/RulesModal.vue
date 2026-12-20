<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue';

const emit = defineEmits<{
  (e: 'close'): void;
}>();

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    emit('close');
  }
}

onMounted(() => window.addEventListener('keydown', onKeydown));
onUnmounted(() => window.removeEventListener('keydown', onKeydown));
</script>

<template>
  <div class="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="rules-modal-title" @click.self="emit('close')">
    <div class="modal-card">
      <div class="modal-header">
        <h3 id="rules-modal-title">قوانین استفاده و رمزنگاری</h3>
        <button type="button" class="close-btn" @click="emit('close')" aria-label="بستن">
          <svg class="icon-svg" viewBox="0 0 24 24">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </div>
      <div class="modal-body">
        <ul class="rules-list">
          <li>پیام‌ها در صورت داشتن کلید، به‌صورت سرتاسری رمزنگاری می‌شوند.</li>
          <li>اگر مخاطب هنوز کلیدی ثبت نکرده باشد، پیام برای خوانا ماندن به‌صورت عادی ارسال می‌شود.</li>
          <li>کلید خصوصی تنها به‌صورت رمزنگاری‌شده روی سرور ذخیره می‌شود و بدون رمز عبور شما قابل گشودن نیست.</li>
          <li>مسئولیت محتوای پیام‌ها بر عهده فرستنده و گیرنده است و سامانه در این زمینه مسئولیتی ندارد.</li>
          <li>از ارسال محتوای غیرقانونی، آزاردهنده یا ناقض حقوق دیگران خودداری فرمایید.</li>
        </ul>
      </div>
      <div class="modal-footer">
        <button type="button" class="primary-btn" @click="emit('close')">متوجه شدم</button>
      </div>
    </div>
  </div>
</template>
