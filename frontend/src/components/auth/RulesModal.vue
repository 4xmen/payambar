<script setup lang="ts">
const emit = defineEmits<{
  (e: 'close'): void;
}>();
</script>

<template>
  <div class="modal-backdrop" @click.self="emit('close')">
    <div class="modal-card">
      <div class="modal-header">
        <h3>قوانین استفاده و رمزنگاری</h3>
        <button class="icon-btn ghost" @click="emit('close')" aria-label="بستن">✕</button>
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
        <button class="primary-btn" @click="emit('close')">متوجه شدم</button>
      </div>
    </div>
  </div>
</template>
