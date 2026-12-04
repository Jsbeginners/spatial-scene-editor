const presets = [
  ['building', '建筑', 'building', { roughness: .8, metalness: 0 }],
  ['ground', '地面', 'ground', { roughness: .94, metalness: 0 }],
  ['vegetation', '植被', 'vegetation', { roughness: .95, metalness: 0 }],
  ['metal', '金属', 'metal', { roughness: .3, metalness: .8 }],
  ['glass', '玻璃', 'glass', { roughness: .14, metalness: 0, ior: 1.5 }],
  ['water', '水面', 'water', { roughness: .16, metalness: 0, ior: 1.333 }],
  ['wood', '木材', 'building', { roughness: .68, metalness: 0 }],
  ['concrete', '混凝土', 'building', { roughness: .88, metalness: 0 }],
  ['unknown', '通用材质', 'unknown', { roughness: .7, metalness: 0 }],
];

export const MATERIAL_PRESETS = Object.freeze(presets.map(([value, label, type, parameters]) =>
  Object.freeze({ value, label, type, parameters: Object.freeze(parameters) })));
export const MATERIAL_PRESET_BY_ID = Object.freeze(Object.fromEntries(MATERIAL_PRESETS.map(preset => [preset.value, preset])));
