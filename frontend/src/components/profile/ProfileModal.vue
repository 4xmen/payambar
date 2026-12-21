<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, type Component } from 'vue';
import BaseDialog from '../ui/BaseDialog.vue';
import ProfileTab from './tabs/ProfileTab.vue';
import AppearanceTab from './tabs/AppearanceTab.vue';
import NotificationsTab from './tabs/NotificationsTab.vue';
import AccountTab from './tabs/AccountTab.vue';
import AboutTab from './tabs/AboutTab.vue';

type ProfileTabId = 'profile' | 'appearance' | 'notifications' | 'account' | 'about';

interface ProfileTabDef {
  id: ProfileTabId;
  label: string;
  component: Component;
}

defineProps<{
  appVersion?: string;
  isOpen: boolean;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'logout'): void;
}>();

const tabs: ProfileTabDef[] = [
  { id: 'profile', label: 'پروفایل', component: ProfileTab },
  { id: 'appearance', label: 'ظاهر', component: AppearanceTab },
  { id: 'notifications', label: 'اعلان‌ها', component: NotificationsTab },
  { id: 'account', label: 'حساب', component: AccountTab },
  { id: 'about', label: 'درباره', component: AboutTab },
];

const dialogRef = ref<InstanceType<typeof BaseDialog> | null>(null);
const activeTabRef = ref<{ isSaving?: boolean } | null>(null);
const activeTab = shallowRef<ProfileTabId>('profile');

const currentTab = computed(
  () => tabs.find((t) => t.id === activeTab.value) ?? tabs[0]
);

function closeModal() {
  dialogRef.value?.close();
}

function onTabKeydown(e: KeyboardEvent) {
  const dir = e.key === 'ArrowRight' ? -1 : e.key === 'ArrowLeft' ? 1 : 0;
  if (!dir && e.key !== 'Home' && e.key !== 'End') return;
  e.preventDefault();
  const i = tabs.findIndex((t) => t.id === activeTab.value);
  const next =
    e.key === 'Home'
      ? 0
      : e.key === 'End'
        ? tabs.length - 1
        : (i + dir + tabs.length) % tabs.length;
  activeTab.value = tabs[next].id;
  nextTick(() => document.getElementById('profile-tab-' + tabs[next].id)?.focus());
}
</script>

<template>
  <BaseDialog
    id="profile-modal"
    ref="dialogRef"
    :is-open="isOpen"
    title="پروفایل و تنظیمات"
    :subtitle="currentTab.label"
    content-class="modal-content profile-modal-sheet"
    footer-class="profile-modal-footer"
    @close="emit('close')"
  >
    <nav class="profile-tabs" role="tablist" aria-label="تنظیمات" @keydown="onTabKeydown">
      <button
        v-for="tab in tabs"
        :key="tab.id"
        type="button"
        role="tab"
        :id="'profile-tab-' + tab.id"
        :tabindex="activeTab === tab.id ? 0 : -1"
        :aria-selected="activeTab === tab.id"
        :class="{ active: activeTab === tab.id }"
        @click="activeTab = tab.id"
      >
        <svg v-if="tab.id === 'profile'" class="profile-tab-icon" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="8" r="4" />
          <path d="M20 21a8 8 0 0 0-16 0" />
        </svg>
        <svg v-else-if="tab.id === 'appearance'" class="profile-tab-icon" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
        </svg>
        <svg v-else-if="tab.id === 'notifications'" class="profile-tab-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
          <path d="M13.73 21a2 2 0 0 1-3.46 0" />
        </svg>
        <svg v-else-if="tab.id === 'account'" class="profile-tab-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
        </svg>
        <svg v-else class="profile-tab-icon" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="10" />
          <path d="M12 16v-4M12 8h.01" />
        </svg>
        <span>{{ tab.label }}</span>
      </button>
    </nav>

    <main class="profile-modal-content" role="tabpanel" :aria-labelledby="'profile-tab-' + activeTab">
      <transition name="tab-switch" mode="out-in">
        <component
          :is="currentTab.component"
          :key="activeTab"
          ref="activeTabRef"
          :is-open="isOpen"
          :app-version="appVersion"
          @close="closeModal"
          @logout="emit('logout')"
        />
      </transition>
    </main>

    <template v-if="activeTab === 'profile'" #footer>
      <div class="profile-footer-actions">
        <button type="button" class="btn-secondary" @click="closeModal">
          انصراف
        </button>
        <button
          type="submit"
          form="profile-form"
          class="btn-primary"
          :disabled="activeTabRef?.isSaving"
        >
          {{ activeTabRef?.isSaving ? 'در حال ذخیره...' : 'ذخیره تغییرات' }}
        </button>
      </div>
    </template>
  </BaseDialog>
</template>

<style scoped>
.profile-tabs {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 4px;
  padding: var(--space-2) var(--space-3);
  border-bottom: 1px solid var(--border);
  background: var(--surface-muted);
  flex-shrink: 0;
}

.profile-tabs button {
  border: 1px solid transparent;
  background: transparent;
  color: var(--muted);
  border-radius: var(--radius-xs);
  padding: 0.45rem 0.25rem;
  min-height: 40px;
  font-weight: 600;
  font-size: 0.78125rem;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease;
  white-space: nowrap;
  text-align: center;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.35rem;
}

.profile-tab-icon {
  width: 15px;
  height: 15px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
  flex-shrink: 0;
}

.profile-tabs button:hover {
  color: var(--ink);
}

.profile-tabs button:focus-visible {
  outline: 2px solid var(--ink);
  outline-offset: -2px;
}

.profile-tabs button.active {
  background: var(--surface);
  border-color: var(--border-subtle);
  color: var(--ink);
  box-shadow: var(--shadow-xs);
}

.profile-modal-content {
  padding: var(--space-5);
  overflow-y: auto;
  flex: 1 1 auto;
  min-height: 0;
}

.profile-footer-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-3);
  width: 100%;
}

.tab-switch-enter-active,
.tab-switch-leave-active {
  transition: opacity 0.14s var(--ease-out), transform 0.14s var(--ease-out);
}
.tab-switch-enter-from {
  opacity: 0;
  transform: translateY(4px);
}
.tab-switch-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}

@media (max-width: 768px) {
  .profile-tabs {
    padding: 0.35rem;
    gap: 3px;
  }

  .profile-tabs button {
    flex-direction: column;
    gap: 2px;
    font-size: 0.72rem;
    padding: 0.4rem 0.15rem;
    min-height: 44px;
  }

  .profile-modal-content {
    padding: var(--space-4);
  }
}
</style>
