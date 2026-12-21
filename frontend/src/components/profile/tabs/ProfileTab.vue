<script setup lang="ts">
import { ref, shallowRef, watch } from 'vue';
import { useAuth } from '../../../composables/useAuth';
import { useToast } from '../../../composables/useToast';

const props = defineProps<{
  isOpen?: boolean;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
}>();

const {
  username,
  profileDisplayName,
  myAvatarUrl,
  saveProfile,
  uploadAvatar,
} = useAuth();
const { showToast } = useToast();

const avatarInputRef = ref<HTMLInputElement | null>(null);
const displayNameEdit = shallowRef<string>(profileDisplayName.value || '');
const uploadingAvatar = shallowRef<boolean>(false);
const isSaving = shallowRef<boolean>(false);

watch(
  [() => props.isOpen, profileDisplayName],
  ([open]) => {
    if (open !== false) {
      displayNameEdit.value = profileDisplayName.value || '';
    }
  },
  { immediate: true }
);

async function handleAvatarUpload(event: Event) {
  const target = event.target as HTMLInputElement;
  const file = target.files?.[0];
  if (!file) return;

  if (!file.type.startsWith('image/')) {
    showToast('لطفاً یک فایل تصویری انتخاب کنید', 'error');
    return;
  }
  if (file.size > 2 * 1024 * 1024) {
    showToast('حجم تصویر باید کمتر از ۲ مگابایت باشد', 'error');
    return;
  }

  uploadingAvatar.value = true;
  try {
    await uploadAvatar(file);
    showToast('تصویر پروفایل به‌روزرسانی شد', 'success');
  } catch (err) {
    console.error('Avatar upload error:', err);
    showToast('خطا در بارگذاری تصویر پروفایل', 'error');
  } finally {
    uploadingAvatar.value = false;
    target.value = '';
  }
}

async function onSaveProfile() {
  if (isSaving.value) return;
  isSaving.value = true;
  try {
    await saveProfile(displayNameEdit.value);
    showToast('پروفایل ذخیره شد', 'success');
    emit('close');
  } catch (err) {
    console.error('Error saving profile:', err);
    showToast('خطا در ذخیره پروفایل', 'error');
  } finally {
    isSaving.value = false;
  }
}

defineExpose({
  onSaveProfile,
  isSaving,
});
</script>

<template>
  <div class="profile-tab-content">
    <div class="profile-identity-card">
      <button
        type="button"
        class="profile-avatar-large"
        @click="avatarInputRef?.click()"
        @keydown.enter.prevent="avatarInputRef?.click()"
        @keydown.space.prevent="avatarInputRef?.click()"
        title="تغییر تصویر پروفایل"
        aria-label="تغییر تصویر پروفایل"
      >
        <img v-if="myAvatarUrl" :src="myAvatarUrl" alt="تصویر پروفایل" class="avatar-img-large" />
        <span v-else>{{ (username || '?').charAt(0).toUpperCase() }}</span>
        <span class="avatar-camera-badge" aria-hidden="true">
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2.2"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
            <circle cx="12" cy="13" r="4" />
          </svg>
        </span>
      </button>
      <input
        type="file"
        ref="avatarInputRef"
        @change="handleAvatarUpload"
        accept="image/*"
        style="display: none"
      />
      <div class="profile-identity-meta">
        <div class="profile-avatar-name">{{ displayNameEdit.trim() || profileDisplayName || username }}</div>
        <div class="profile-username-badge" dir="ltr">@{{ username }}</div>
        <div v-if="uploadingAvatar" class="avatar-upload-status">در حال بارگذاری...</div>
        <div v-else class="profile-avatar-hint">برای تغییر تصویر، روی عکس بزنید</div>
      </div>
    </div>

    <form id="profile-form" class="settings-card profile-section" @submit.prevent="onSaveProfile">
      <div class="profile-form-group">
        <label for="profile-username">نام کاربری</label>
        <input id="profile-username" type="text" dir="ltr" :value="username" disabled />
      </div>
      <div class="profile-form-group">
        <label for="profile-display-name">نام نمایشی</label>
        <input
          id="profile-display-name"
          type="text"
          v-model="displayNameEdit"
          autocomplete="name"
          placeholder="نام نمایشی خود را وارد کنید"
        />
        <span class="field-caption">این نام برای مخاطبان شما در گفتگوها نمایش داده می‌شود.</span>
      </div>
    </form>
  </div>
</template>

<style scoped>
.profile-tab-content {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.profile-identity-card {
  display: flex;
  align-items: center;
  gap: var(--space-4);
  padding: var(--space-4);
  background: var(--surface-muted);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}

.profile-avatar-large {
  width: 72px;
  height: 72px;
  flex-shrink: 0;
  border-radius: var(--radius-full);
  background: var(--avatar-bg);
  color: var(--avatar-text);
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 700;
  font-size: 1.625rem;
  overflow: visible;
  position: relative;
  box-shadow: var(--shadow-sm);
  border: 2px solid var(--avatar-border);
  cursor: pointer;
  transition: transform 0.18s ease, box-shadow 0.18s ease;
  padding: 0;
  font-family: inherit;
}

.avatar-img-large {
  width: 100%;
  height: 100%;
  object-fit: cover;
  border-radius: var(--radius-full);
}

.profile-avatar-large:hover,
.profile-avatar-large:focus-visible {
  transform: scale(1.03);
  box-shadow: var(--shadow-md);
  outline: 2px solid var(--ink);
  outline-offset: 2px;
}

.avatar-camera-badge {
  position: absolute;
  bottom: -2px;
  left: -2px;
  width: 26px;
  height: 26px;
  border-radius: var(--radius-full);
  background: var(--surface);
  color: var(--ink);
  border: 1px solid var(--border);
  box-shadow: var(--shadow-sm);
  display: flex;
  align-items: center;
  justify-content: center;
}

.profile-identity-meta {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.2rem;
  min-width: 0;
  flex: 1;
}

.profile-avatar-name {
  font-weight: 700;
  font-size: 1.0625rem;
  color: var(--ink);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.profile-username-badge {
  font-size: var(--font-xs);
  font-weight: 600;
  color: var(--muted);
  background: var(--surface);
  border: 1px solid var(--border);
  padding: 0.1rem 0.5rem;
  border-radius: var(--radius-full);
}

.profile-avatar-hint,
.avatar-upload-status {
  font-size: var(--font-xs);
  color: var(--muted);
  margin-top: 0.15rem;
}

.profile-form-group {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}

.profile-form-group label {
  font-weight: 600;
  font-size: 0.8125rem;
  color: var(--ink-secondary);
}

.profile-form-group input {
  padding: 0.65rem 0.85rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  font-size: 0.9375rem;
  background: var(--surface);
  color: var(--ink);
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.profile-form-group input:focus {
  outline: none;
  border-color: var(--ink);
  box-shadow: 0 0 0 3px rgba(24, 24, 27, 0.08);
}

.profile-form-group input:disabled {
  background: var(--surface-muted);
  color: var(--muted);
  cursor: not-allowed;
}

.field-caption {
  font-size: var(--font-xs);
  color: var(--muted);
  margin-top: 0.1rem;
}
</style>
