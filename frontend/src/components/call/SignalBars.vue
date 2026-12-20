<script setup lang="ts">
import { computed } from 'vue';
import type { CallConnectionState, ConnectionQualityLevel } from '../../composables/useCall';

const props = defineProps<{
  connectionState?: CallConnectionState;
  connectionQuality?: ConnectionQualityLevel;
}>();

const activeSignalBars = computed(() => {
  if (props.connectionState === 'reconnecting') return 1;
  return props.connectionQuality ?? 0;
});

const qualityMeta = computed(() => {
  if (props.connectionState === 'reconnecting' || activeSignalBars.value === 1) {
    return {
      stateClass: 'is-poor',
      label: props.connectionState === 'reconnecting' ? 'اتصال ناپایدار' : 'کیفیت ارتباط: ضعیف',
    };
  }
  if (activeSignalBars.value === 2) {
    return { stateClass: 'is-fair', label: 'کیفیت ارتباط: متوسط' };
  }
  if (activeSignalBars.value === 3) {
    return { stateClass: 'is-good', label: 'کیفیت ارتباط: خوب' };
  }
  if (activeSignalBars.value === 4) {
    return { stateClass: 'is-good', label: 'کیفیت ارتباط: عالی' };
  }
  return { stateClass: 'is-connecting', label: 'در حال سنجش کیفیت ارتباط...' };
});
</script>

<template>
  <span
    class="signal-bars"
    :class="qualityMeta.stateClass"
    role="img"
    :aria-label="qualityMeta.label"
    :title="qualityMeta.label"
  >
    <span
      v-for="bar in 4"
      :key="bar"
      class="signal-bar"
      :class="{ active: bar <= activeSignalBars }"
    ></span>
  </span>
</template>

<style scoped>
.signal-bars {
  display: inline-flex;
  align-items: flex-end;
  gap: 2px;
  height: 14px;
  padding: 0 4px;
  flex-shrink: 0;
}

.signal-bar {
  width: 3px;
  border-radius: 1.5px;
  background: rgba(255, 255, 255, 0.25);
  transition: background-color 0.2s ease;
}

.signal-bar:nth-child(1) {
  height: 4px;
}

.signal-bar:nth-child(2) {
  height: 7px;
}

.signal-bar:nth-child(3) {
  height: 10px;
}

.signal-bar:nth-child(4) {
  height: 13px;
}

.signal-bars.is-good .signal-bar.active {
  background: #22c55e;
}

.signal-bars.is-fair .signal-bar.active {
  background: #f59e0b;
}

.signal-bars.is-poor .signal-bar.active {
  background: #ef4444;
}

.signal-bars.is-connecting .signal-bar.active {
  background: rgba(255, 255, 255, 0.7);
}
</style>
