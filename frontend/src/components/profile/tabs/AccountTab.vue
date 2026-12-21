<script setup lang="ts">
import { shallowRef } from 'vue';
import { useAuth } from '../../../composables/useAuth';
import { useConfirm } from '../../../composables/useConfirm';
import { useToast } from '../../../composables/useToast';

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'logout'): void;
}>();

const { username, deleteAccount } = useAuth();
const { confirm } = useConfirm();
const { showToast } = useToast();

const deleteAccountConfirm = shallowRef<string>('');
const deletingAccount = shallowRef<boolean>(false);

async function onLogout() {
  const ok = await confirm({
    title: 'خروج از حساب',
    message: 'آیا از خروج از حساب کاربری اطمینان دارید؟',
    confirmText: 'خروج',
    cancelText: 'انصراف',
    variant: 'danger',
  });
  if (ok) {
    emit('close');
    emit('logout');
  }
}

async function onDeleteAccount() {
  if (!username.value || deleteAccountConfirm.value.trim() !== username.value) {
    showToast('نام کاربری نادرست است', 'error');
    return;
  }
  const ok = await confirm({
    title: 'حذف دائمی حساب کاربری',
    message: 'این کار قابل بازگشت نیست و همه پیام‌ها و اطلاعات شما پاک خواهد شد. آیا اطمینان دارید؟',
    confirmText: 'حذف دائمی حساب',
    cancelText: 'انصراف',
    variant: 'danger',
  });
  if (!ok) {
    return;
  }

  deletingAccount.value = true;
  try {
    await deleteAccount(deleteAccountConfirm.value);
    showToast('حساب کاربری حذف شد', 'success');
    emit('close');
    emit('logout');
  } catch (err: any) {
    console.error('Error deleting account:', err);
    showToast(err.message || 'خطا در حذف حساب', 'error');
  } finally {
    deletingAccount.value = false;
  }
}
</script>

<template>
  <div class="profile-section">
    <div class="settings-card account-session-card">
      <div class="account-session-info">
        <div class="account-card-title">نشست فعلی</div>
        <div class="account-card-desc">وارد شده با نام کاربری <span dir="ltr">@{{ username }}</span></div>
      </div>
      <button type="button" class="btn-logout-inline" @click="onLogout">
        <svg
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path>
          <polyline points="16 17 21 12 16 7"></polyline>
          <line x1="21" y1="12" x2="9" y2="12"></line>
        </svg>
        خروج از حساب
      </button>
    </div>

    <div class="settings-card account-danger-card">
      <div class="account-card-title danger-title">حذف دائمی حساب کاربری</div>
      <div class="danger-text">
        برای حذف حساب، نام کاربری خود را وارد کنید. این کار قابل بازگشت نیست.
      </div>
      <input
        type="text"
        dir="ltr"
        v-model="deleteAccountConfirm"
        placeholder="نام کاربری"
        class="danger-input"
      />
      <button
        type="button"
        class="btn-danger"
        @click="onDeleteAccount"
        :disabled="deletingAccount || deleteAccountConfirm.trim() !== username"
      >
        {{ deletingAccount ? 'در حال حذف...' : 'حذف حساب' }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.account-session-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
}

.account-session-info {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
}

.account-card-title {
  font-size: var(--font-base);
  font-weight: 700;
  color: var(--ink);
}

.account-card-desc {
  font-size: var(--font-xs);
  color: var(--muted);
}

.account-danger-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  border-color: var(--danger-border);
  background: var(--surface);
}

.danger-title {
  color: var(--danger-text);
}

.btn-logout-inline {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  padding: 0.55rem 0.95rem;
  background: var(--surface-muted);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  color: var(--ink);
  font-size: 0.875rem;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease;
}

.btn-logout-inline:hover {
  background: var(--surface-hover);
  border-color: var(--border-strong);
}

.danger-text {
  color: var(--danger-text);
  font-size: 0.84375rem;
  line-height: 1.55;
  background: var(--danger-bg);
  border: 1px solid var(--danger-border);
  padding: 0.75rem 0.95rem;
  border-radius: var(--radius-sm);
}

.danger-input {
  width: 100%;
  padding: 0.65rem 0.85rem;
  border: 1px solid var(--danger-border);
  border-radius: var(--radius-sm);
  font-size: 0.9375rem;
  background: var(--surface);
  color: var(--ink);
}

.danger-input:focus {
  outline: none;
  border-color: var(--danger);
  box-shadow: 0 0 0 3px rgba(220, 38, 38, 0.12);
}
</style>
