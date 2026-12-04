<script setup>
defineProps({ fields: { type: Array, required: true }, values: { type: Object, required: true } });
const emit = defineEmits(['change']);
function changeNumber(event, key) {
  const input = event.target;
  if (input.value === '' || !Number.isFinite(input.valueAsNumber)) return;
  const value = Math.max(Number(input.min), Math.min(Number(input.max), input.valueAsNumber));
  input.value = value;
  emit('change', key, value);
}
</script>

<template>
  <div class="fields">
    <label v-for="[key, label, initial, min, max, step] in fields" :key="key" class="field">
      <span>{{ label }}</span>
      <input :aria-label="label" v-if="typeof initial === 'boolean'" type="checkbox" class="switch" :checked="values[key]" @change="emit('change', key, $event.target.checked)">
      <input :aria-label="label" v-else-if="typeof initial === 'number'" type="number" :min="min" :max="max" :step="step" :value="values[key]" @change="changeNumber($event, key)" @keydown.enter="$event.target.blur()">
      <select :aria-label="label" v-else-if="typeof min === 'object'" :value="values[key]" @change="emit('change', key, $event.target.value)">
        <option v-for="(option, value) in min" :key="value" :value="value">{{ option }}</option>
      </select>
      <input :aria-label="label" v-else :type="min" :value="values[key]" @change="emit('change', key, $event.target.value)">
    </label>
  </div>
</template>
