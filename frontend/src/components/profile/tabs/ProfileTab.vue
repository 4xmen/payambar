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
