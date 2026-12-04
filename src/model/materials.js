import * as THREE from 'three';
import { MATERIAL_PRESET_BY_ID } from './materialPresets.js';
export { MATERIAL_PRESETS } from './materialPresets.js';

export const MATERIAL_TYPE_LABELS = Object.freeze({
  building: '建筑', ground: '地面 / 道路', vegetation: '植被',
  metal: '金属', glass: '玻璃', water: '水面', unknown: '通用材质',
});

// More specific names precede broad rules: glass frames are metal; grass pavers
// and washed stone are paving; an atlas on a building remains a building.
const NAME_RULES = [
  ['metal', /玻璃框|窗框|门框|铝|钢|铁|铜|金属|光伏|(?:^|\s)(?:aluminium|aluminum|metal|steel|iron|copper|brass|frame|frames|solar panel)(?:\s|$)/i],
  ['ground', /植草砖|水洗石|铺地|铺装|地砖|路牙|路沿|路缘|人行道|卫星|(?:^|\s)(?:grass paver|washed stone|sidewalk|paver|paving|curb|kerb|satellite)(?:\s|$)/i],
  ['water', /水面|水底|池水|湖水|河水|水池|泳池|湖泊|河流|(?:^|\s)(?:水|water|lake|pond|river|pool|ocean|canal)(?:\s|$)/i],
  ['glass', /玻璃|内透|幕墙|(?:^|\s)(?:glass|glazing|window|windows|curtain wall|bl)(?:\s|$)/i],
  ['vegetation', /草|树|叶|植被|绿化|灌木|(?:^|\s)(?:grass|lawn|tree|trees|leaf|leaves|foliage|vegetation|plant|plants|shrub|bark)(?:\s|$)/i],
  ['ground', /地面|地形|土地|土壤|道路|沥青|路面|停车场|地坪|(?:^|\s)(?:路|lu|ground|terrain|land|soil|road|roads|asphalt|pavement|floor|parking)(?:\s|$)/i],
  ['building', /建筑|楼|墙|屋顶|屋面|天面|房|涂料|砖|混凝土|(?:^|\s)(?:building|buildings|wall|walls|roof|roofs|facade|concrete|brick|paint|house)(?:\s|$)/i],
];

function normalizedName(value = '') {
  return String(value).replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([a-zA-Z])\d+/g, '$1 ').replace(/[_\-.#\d]+/g, ' ').toLowerCase();
}

function matchName(name) {
  const value = normalizedName(name);
  return NAME_RULES.find(([, expression]) => expression.test(value))?.[0];
}

function cloneValue(value, seen = new WeakMap()) {
  if (!value || typeof value !== 'object' || value.isTexture) return value;
  if (seen.has(value)) return seen.get(value);
  if (value.clone && !value.isObject3D && !value.isMaterial) return value.clone();
  if (Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype) {
    const cloned = Array.isArray(value) ? [] : {};
    seen.set(value, cloned);
    for (const key of Object.keys(value)) cloned[key] = cloneValue(value[key], seen);
    return cloned;
  }
  return value;
}

function normalizedMaterial(original) {
  const material = new THREE.MeshPhysicalMaterial({ roughness: 0.72, metalness: 0 });
  // Copy compatible PBR, Phong and basic-material fields without sharing mutable
  // Color/Vector values or losing PhysicalMaterial's PHYSICAL shader definition.
  for (const key of Object.keys(material)) {
    if (['id', 'uuid', 'type', 'version', 'defines', '_listeners'].includes(key)
        || key.startsWith('is') || original[key] === undefined) continue;
    material[key] = cloneValue(original[key]);
  }
  material.defines = { STANDARD: '', PHYSICAL: '' };
  if (!original.isMeshStandardMaterial && Number.isFinite(original.shininess)) {
    material.roughness = THREE.MathUtils.clamp(Math.sqrt(2 / (original.shininess + 2)), 0.06, 1);
  }
  if (original.isMeshStandardMaterial) {
    material.onBeforeCompile = original.onBeforeCompile;
    material.customProgramCacheKey = original.customProgramCacheKey;
  }
  return material;
}

function classify(material, mesh) {
  return matchName(material.name) || (material.transmission > .1 ? 'glass' : undefined)
    || (material.metalness >= .65 ? 'metal' : undefined) || matchName(mesh.name) || 'unknown';
}

export function prepareModelMaterials(root) {
  const entries = [];
  root.traverse(mesh => {
    if (!mesh.isMesh || !mesh.material) return;
    const originals = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    if (Array.isArray(mesh.material)) mesh.material = originals.slice();
    originals.forEach((original, materialIndex) => {
      if (!original?.isMaterial) return;
      entries.push({
        id: mesh.uuid + ':' + materialIndex, mesh, materialIndex, original, material: original, variant: null,
        name: original.name || mesh.name || `材质 ${entries.length + 1}`,
        autoType: classify(original, mesh),
      });
    });
  });
  return entries;
}

export function applyMaterialProfile(entries, profile, overrides) {
  for (const entry of entries) {
    const id = overrides.get(entry.id)?.preset;
    const preset = (id && MATERIAL_PRESET_BY_ID[id]) || (profile === 'auto' && MATERIAL_PRESET_BY_ID[entry.autoType]);
    let material = entry.original;
    if (preset) {
      if (entry.preset !== preset) {
        entry.variant?.dispose();
        entry.variant = normalizedMaterial(entry.original);
        entry.variant.setValues(preset.parameters);
        entry.preset = preset;
      }
      material = entry.variant;
    }
    entry.material = material;
    if (Array.isArray(entry.mesh.material)) entry.mesh.material[entry.materialIndex] = material;
    else entry.mesh.material = material;
  }
}

export function disposeMaterialEntries(entries) {
  for (const entry of entries) entry.variant?.dispose();
}
