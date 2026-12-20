<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useAuth } from '../../../composables/useAuth';
import { useToast } from '../../../composables/useToast';
import { subscribePush, unsubscribePush } from '../../../services/push';
import { API_URL } from '../../../services/api';

const { token } = useAuth();
const { showToast } = useToast();

const pushNotificationsEnabled = ref<boolean>(
  typeof localStorage !== 'undefined' && localStorage.getItem('pushNotificationsEnabled') === 'true'
);

const pushSupported = typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window;

onMounted(async () => {
  if (!pushSupported) return;
  try {
    const granted = typeof Notification !== 'undefined' && Notification.permission === 'granted';
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    const active = granted && Boolean(sub);
    pushNotificationsEnabled.value = active;
    if (typeof localStorage !== 'undefined') {
      if (active) {
        localStorage.setItem('pushNotificationsEnabled', 'true');
      } else {
        localStorage.removeItem('pushNotificationsEnabled');
      }
    }
  } catch {
    pushNotificationsEnabled.value = false;
  }
});

async function togglePushNotifications() {
  if (!token.value) return;
  if (pushNotificationsEnabled.value) {
    try {
      await subscribePush(API_URL, token.value);
      localStorage.setItem('pushNotificationsEnabled', 'true');
      showToast('اعلان پیام‌ها فعال شد');
    } catch (err) {
      console.error('Push subscribe failed:', err);
      pushNotificationsEnabled.value = false;
      localStorage.removeItem('pushNotificationsEnabled');
      showToast('خطا در فعال‌سازی اعلان‌ها', 'error');
    }
  } else {
    try {
      await unsubscribePush(API_URL, token.value);
    } catch (err) {
      console.error('Push unsubscribe failed:', err);
    }
    localStorage.removeItem('pushNotificationsEnabled');
    showToast('اعلان پیام‌ها غیرفعال شد');
  }
}
</script>

<template>
  <div class="profile-section">
    <div class="profile-form-group push-toggle-group">
      <div class="push-toggle-text">
        <label for="push-toggle">اعلان پیام جدید</label>
        <p class="field-hint">{{ pushSupported ? 'دریافت اعلان هنگام رسیدن پیام جدید، حتی زمانی که برنامه بسته است.' : 'مرورگر شما از اعلان‌ها پشتیبانی نمی‌کند.' }}</p>
      </div>
      <label class="toggle-switch">
        <input
          id="push-toggle"
          type="checkbox"
          :disabled="!pushSupported"
          v-model="pushNotificationsEnabled"
          @change="togglePushNotifications"
        />
        <span class="toggle-slider"></span>
      </label>
    </div>
  </div>
</template>
