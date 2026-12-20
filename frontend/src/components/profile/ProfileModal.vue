<script setup lang="ts">
import { computed, nextTick, onMounted, ref, shallowRef, watch } from 'vue';
import ProfileTab from './tabs/ProfileTab.vue';
import AppearanceTab from './tabs/AppearanceTab.vue';
import NotificationsTab from './tabs/NotificationsTab.vue';
import AccountTab from './tabs/AccountTab.vue';
import AboutTab from './tabs/AboutTab.vue';
import { useDialog } from '../../composables/useDialog';

type ProfileTabId = 'profile' | 'appearance' | 'notifications' | 'account' | 'about';

const props = defineProps<{
  appVersion?: string;
  isOpen: boolean;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'logout'): void;
}>();

const tabs: { id: ProfileTabId; label: string }[] = [
  { id: 'profile', label: 'پروفایل' },
  { id: 'appearance', label: 'ظاهر' },
  { id: 'notifications', label: 'اعلان‌ها' },
  { id: 'account', label: 'حساب' },
  { id: 'about', label: 'درباره' },
];

const dialogRef = ref<HTMLDialogElement | null>(null);
const profileTabRef = ref<InstanceType<typeof ProfileTab> | null>(null);
const activeTab = shallowRef<ProfileTabId>('profile');
const {
  isClosing,
  openDialog,
  closeDialog: closeModal,
  onDialogPointerDown,
  onDialogClick,
} = useDialog(dialogRef, () => emit('close'));

const activeTabLabel = computed(() => {
  return tabs.find((t) => t.id === activeTab.value)?.label || 'پروفایل';
});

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
      closeModal();
    }
  }
);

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

function handleNativeClose() {
  emit('close');
}
</script>

<template>
  <dialog
    id="profile-modal"
    ref="dialogRef"
    closedby="any"
    :class="['modal', { 'modal-closing': isClosing }]"
    aria-labelledby="profile-modal-title"
    @cancel.prevent="closeModal"
    @close="handleNativeClose"
    @pointerdown="onDialogPointerDown"
    @click="onDialogClick($event, closeModal)"
  >
    <div class="modal-content profile-modal-sheet" tabindex="-1" autofocus>
      <header class="modal-header profile-modal-header">
        <div class="profile-modal-heading">
          <h3 id="profile-modal-title">پروفایل و تنظیمات</h3>
          <span class="profile-modal-subtitle">{{ activeTabLabel }}</span>
        </div>
        <button type="button" class="close-btn" aria-label="بستن" @click="closeModal">
          <svg class="icon-svg" viewBox="0 0 24 24">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </header>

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
          <ProfileTab
            v-if="activeTab === 'profile'"
            key="profile"
            ref="profileTabRef"
            :is-open="isOpen"
            @close="closeModal"
          />

          <AppearanceTab
            v-else-if="activeTab === 'appearance'"
            key="appearance"
          />

          <NotificationsTab
            v-else-if="activeTab === 'notifications'"
            key="notifications"
          />

          <AccountTab
            v-else-if="activeTab === 'account'"
            key="account"
            @close="closeModal"
            @logout="emit('logout')"
          />

          <AboutTab
            v-else
            key="about"
            :app-version="appVersion"
          />
        </transition>
      </main>

      <footer class="profile-modal-footer" v-if="activeTab === 'profile'">
        <div class="profile-footer-actions">
          <button type="button" class="btn-secondary" @click="closeModal">
            انصراف
          </button>
          <button
            type="submit"
            form="profile-form"
            class="btn-primary"
            :disabled="profileTabRef?.isSaving"
          >
            {{ profileTabRef?.isSaving ? 'در حال ذخیره...' : 'ذخیره تغییرات' }}
          </button>
        </div>
      </footer>
    </div>
  </dialog>
</template>
