<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue';
import { MATERIAL_PRESETS, MATERIAL_TYPE_LABELS } from './model/materials.js';
import { indexUpload } from './assets.js';
import { mountViewport } from './runtime.js';
import { previewModel } from './preview.js';
import { createHistory, createNode, createProject, descendants, makeId, normalizeProject, PRIMITIVES, readCoordinate, SETTINGS, TEXTURE_SLOTS } from './project.js';
import { exportProject, exportSettings, importProject, importSettings, loadLocal, saveLocal } from './storage.js';
import Fields from './Fields.vue';

const project = shallowRef(createProject());
const history = createHistory(project.value);
let blobs = new Map(), runtime, stopPreview, previewGeneration = 0, projectGeneration = 0, active = true;
const terrainAttribution = import.meta.env.VITE_TERRAIN_ATTRIBUTION || '影像与高程由部署方配置';
const viewport = ref(), modelFiles = ref(), folderFiles = ref(), projectFile = ref(), settingsFile = ref(), previewViewport = ref();
const selectedId = ref('pavilion'), inspector = ref('object'), drawer = ref('scene'), mode = ref('translate'), space = ref('world');
const view = ref('perspective'), collapsed = ref(new Set()), filter = ref(''), searchAsset = ref('');
const addType = ref('pavilion'), slotIndex = ref(0), materialVersion = ref(0), previewTab = ref(null), previewUrl = ref('');
const paused = ref(false), ready = ref(false), busy = ref(''), progress = ref(''), status = ref(''), dirty = ref(false);
const stats = ref({}), terrain = ref({ state: 'local' }), coordinate = ref(null), issues = ref([]), startupError = ref('');
const locate = ref({ longitude: '', latitude: '', height: '' });
const panels = { geo: '地理', sky: '天空', clouds: '体积云', render: '渲染', debug: '诊断' };
const objectTypes = { group: '组', model: '模型', water: '水体' };
const modes = { translate: ['✥', '移动', 'W'], rotate: ['⟳', '旋转', 'E'], scale: ['⤢', '缩放', 'R'] };
const poseFields = [['position', '位置 m'], ['rotation', '旋转 °'], ['scale', '缩放']];
const pbrFields = [['color', '基础色', '#ffffff', 'color'], ['roughness', '粗糙度', .7, 0, 1, .01],
  ['metalness', '金属度', 0, 0, 1, .01], ['emissiveIntensity', '自发光强度', 0, 0, 10, .01]];
const fitFields = [['fit', '贴合地形', false], ['slope', '沿坡面对齐', false], ['match', '匹配影像色彩', false],
  ['offset', '贴地偏移 m', 0, -10000, 10000, .01]];

const selected = computed(() => project.value.nodes.find(node => node.id === selectedId.value));
const projectNameDraft = ref(project.value.name), objectNameDraft = ref(selected.value?.name || '');
const sceneTree = ref(), treeHeight = ref(0), treeScroll = ref(0);
const treeRowHeight = 35, treeOverscan = 8;
watch(sceneTree, (element, _, onCleanup) => {
  if (!element) return;
  const measure = () => { treeHeight.value = element.clientHeight; treeScroll.value = element.scrollTop; };
  const observer = new ResizeObserver(measure);
  observer.observe(element);
  measure();
  onCleanup(() => observer.disconnect());
});
watch(filter, () => { if (sceneTree.value) sceneTree.value.scrollTop = 0; treeScroll.value = 0; });
watch(() => project.value.name, value => { projectNameDraft.value = value; });
watch([selectedId, () => selected.value?.name], ([, value]) => { objectNameDraft.value = value || ''; });
const treeRows = computed(() => {
  const term = filter.value.trim().toLowerCase();
  const children = new Map();
  for (const node of project.value.nodes) {
    const branch = children.get(node.parentId) || [];
    branch.push(node); children.set(node.parentId, branch);
  }
  const matching = new Set();
  const nodes = new Map(project.value.nodes.map(node => [node.id, node]));
  if (term) {
    for (const node of project.value.nodes.filter(node => node.name.toLowerCase().includes(term))) {
      for (let parent = node; parent && !matching.has(parent.id); parent = nodes.get(parent.parentId)) matching.add(parent.id);
    }
  }
  const rows = [];
  const branches = [{ nodes: children.get(null) || [], index: 0, visible: true }];
  while (branches.length) {
    const branch = branches.at(-1);
    const node = branch.nodes[branch.index++];
    if (!node) { branches.pop(); continue; }
    if (term && !matching.has(node.id)) continue;
    const expanded = !!term || !collapsed.value.has(node.id);
    const shown = branch.visible && node.visible;
    const nested = children.get(node.id);
    rows.push({ node, depth: branches.length - 1, shown, expanded, hasChildren: !!nested });
    if (expanded && nested) branches.push({ nodes: nested, index: 0, visible: shown });
  }
  return rows;
});
const treeWindow = computed(() => {
  const rows = treeRows.value;
  const maxStart = Math.max(0, rows.length - Math.ceil(treeHeight.value / treeRowHeight));
  const start = Math.max(0, Math.min(maxStart, Math.floor(treeScroll.value / treeRowHeight)) - treeOverscan);
  const end = Math.min(rows.length, start + Math.ceil(treeHeight.value / treeRowHeight) + treeOverscan * 2);
  return { rows: rows.slice(start, end), top: start * treeRowHeight, bottom: (rows.length - end) * treeRowHeight };
});
const groups = computed(previous => {
  if (!selectedId.value) return [];
  const { nodes } = project.value;
  const excluded = nodes.some(node => node.parentId === selectedId.value)
    ? descendants(nodes, selectedId.value) : new Set([selectedId.value]);
  const options = nodes.filter(node => node.type === 'group' && !excluded.has(node.id));
  return previous?.length === options.length && options.every((node, index) =>
    node.id === previous[index].id && node.name === previous[index].name) ? previous : options;
});
const catalog = computed(() => {
  const builtins = Object.entries(PRIMITIVES).map(([id, name]) => ({ id, name, type: 'primitive' }));
  const term = searchAsset.value.trim().toLowerCase();
  return [...builtins, ...project.value.assets].filter(asset => !term || asset.name.toLowerCase().includes(term));
});
const pose = computed(() => { materialVersion.value; return runtime?.pose(selectedId.value) || selected.value; });
const poseDraft = ref({});
watch([selectedId, pose], ([id, next], previous) => {
  if (!next) return;
  const [previousId, previousPose] = previous || [];
  for (const [field] of poseFields) {
    if (id !== previousId || !poseDraft.value[field]) {
      poseDraft.value[field] = [...next[field]];
      continue;
    }
    next[field].forEach((value, index) => {
      if (value !== previousPose?.[field]?.[index]) poseDraft.value[field][index] = value;
    });
  }
}, { immediate: true, flush: 'sync' });
const slots = computed(() => { materialVersion.value; return runtime?.materialSlots(selectedId.value) || []; });
const materialValues = computed(() => ({ ...slots.value[slotIndex.value], ...selected.value?.materials?.[slotIndex.value] }));
const textureAssets = computed(() => project.value.assets.filter(asset => asset.type === 'texture'));
const canUndo = computed(() => { project.value; return history.canUndo; });
const canRedo = computed(() => { project.value; return history.canRedo; });
const counts = computed(() => ({ nodes: project.value.nodes.length, assets: project.value.assets.length }));
const positionText = computed(() => {
  if (!coordinate.value) return '';
  return formatCoordinate(coordinate.value);
});
const terrainLabel = computed(() => ({
  ready: `影像 Z${terrain.value.zoom} · 高程 ${terrain.value.height?.toFixed(1)} m`,
  local: '本地平面 · 米制', error: '地形加载失败', loading: `地形加载 ${terrain.value.progress}%`,
})[terrain.value.state]);

watch([selectedId, mode, space], ([id, editMode, editSpace]) => runtime?.setSelection(id, editMode, editSpace));
watch(selectedId, id => {
  slotIndex.value = 0;
  const point = project.value.nodes.find(node => node.id === id)?.geo || runtime?.getLocation(id);
  fillLocation(point);
});
watch(() => terrain.value.state, value => {
  if (value === 'ready') fillLocation(selected.value?.geo || runtime?.getLocation(selectedId.value));
});
watch(paused, next => runtime?.setPaused(next));


function notify(message) { status.value = message; }
function issue(message) {
  issues.value = [{ message, time: new Date().toLocaleTimeString() }, ...issues.value.filter(item => item.message !== message)].slice(0, 14);
  notify(message);
}

function show(next, edit = true) {
  if (project.value === next) return;
  project.value = next;
  if (edit) dirty.value = true;
  if (!next.nodes.some(node => node.id === selectedId.value)) selectedId.value = null;
  runtime?.sync(next);
  runtime?.setSelection(selectedId.value, mode.value, space.value);
  const retainedFiles = history.retainedFileKeys();
  for (const key of blobs.keys()) if (!retainedFiles.has(key)) blobs.delete(key);
  const retainedAssets = history.retainedAssetIds();
  for (const asset of pendingUpload?.assets || []) retainedAssets.add(asset.id);
  runtime?.library.prune(retainedAssets);
  materialVersion.value++;
}

function edit(change) {
  try {
    const next = structuredClone(project.value);
    change(next);
    show(history.commit(normalizeProject(next)));
  }
  catch (error) { issue(error.message); }
}
function editNode(id, patch) {
  try { show(history.commitNode(id, patch)); }
  catch (error) { issue(error.message); }
}
function changeSettings(patch) { show(history.commitSettings(patch)); }
function changeSetting(section, key, value) { changeSettings({ [section]: { [key]: value } }); }
function selectNode(id, useInspector = false) {
  selectedId.value = id;
  if (useInspector) inspector.value = 'object';
}
function toggleBranch(id) {
  const next = new Set(collapsed.value);
  if (next.has(id)) next.delete(id); else next.add(id);
  collapsed.value = next;
}
function addObject(kind, asset) {
  const type = ['group', 'water'].includes(kind) ? kind : 'model';
  const parentId = selected.value?.type === 'group' && type !== 'group' ? selectedId.value : null;
  const node = createNode(type, {
    name: asset?.name || PRIMITIVES[kind] || (type === 'group' ? '新建组' : '水面'),
    parentId, ...(type === 'model' ? { primitive: asset ? 'box' : kind, assetId: asset?.id ?? null, fit: true, match: true } : {}),
    ...(type === 'water' ? { position: [0, .6, 0] } : {}),
  });
  if (parentId && collapsed.value.has(parentId)) toggleBranch(parentId);
  edit(next => next.nodes.push(node));
  selectNode(node.id, true);
}
function removeNode(id) {
  const names = descendants(project.value.nodes, id);
  edit(next => { next.nodes = next.nodes.filter(node => !names.has(node.id)); });
}
function duplicateNode(id) {
  const originalNodes = descendants(project.value.nodes, id);
  const remap = new Map([...originalNodes].map(original => [original, makeId()]));
  edit(next => {
    const copies = next.nodes.filter(node => remap.has(node.id)).map(node => ({
      ...structuredClone(node), id: remap.get(node.id),
      ...(node.id === id ? { name: node.name + ' 副本', position: [node.position[0] + 5, node.position[1], node.position[2]], geo: null }
        : { parentId: remap.get(node.parentId) }),
    }));
    next.nodes.push(...copies);
  });
  selectNode(remap.get(id), true);
}
function reparent(event) {
  const parentId = event.target.value || null;
  const { id, slope } = selected.value;
  const pose = runtime?.reparent(id, parentId);
  // World-aligned terrain correction is reapplied after changing the parent.
  if (slope && pose) delete pose.rotation;
  edit(next => Object.assign(next.nodes.find(node => node.id === id), pose, { parentId }));
}
function poseChange(field, index, event) {
  const value = event.target.valueAsNumber;
  if (!Number.isFinite(value)) {
    poseDraft.value[field][index] = pose.value[field][index];
    return;
  }
  const array = [...pose.value[field]];
  const delta = value - array[index];
  array[index] = field === 'scale' ? Math.max(.0001, value) : value;
  editNode(selectedId.value, { [field]: array, ...(field === 'position' ? { geo: null } : {}),
    ...(field === 'position' && index === 1 && selected.value.fit ? {
      offset: selected.value.offset + (runtime?.worldHeightDelta(selectedId.value, delta) ?? delta),
    } : {}),
    ...(field === 'rotation' ? { slope: false } : {}) });
  poseDraft.value[field][index] = runtime?.pose(selectedId.value)?.[field][index] ?? array[index];
}
function updateMaterial(key, value) {
  const materials = { ...selected.value.materials };
  const values = { ...materials[slotIndex.value] };
  if (value == null || value === '') delete values[key];
  else values[key] = value;
  if (Object.keys(values).some(key => key !== 'textures') || Object.keys(values.textures || {}).length) materials[slotIndex.value] = values;
  else delete materials[slotIndex.value];
  editNode(selectedId.value, { materials });
}
function updateTexture(slot, id) {
  const textures = { ...materialValues.value.textures };
  if (id) textures[slot] = id;
  else delete textures[slot];
  updateMaterial('textures', textures);
}
function resetMaterial() {
  const materials = { ...selected.value.materials };
  delete materials[slotIndex.value];
  editNode(selectedId.value, { materials });
}
function setView(next) { view.value = next; runtime?.presetView(next); }
function undo() { show(history.undo()); }
function redo() { show(history.redo()); }

async function operation(label, action) {
  if (busy.value) return;
  busy.value = label;
  progress.value = '';
  try { await action(); }
  catch (error) { issue(error?.message || String(error)); }
  finally { busy.value = ''; progress.value = ''; }
}
async function upload(event) {
  const files = Array.from(event.target.files || []);
  event.target.value = '';
  if (!files.length || !runtime) return;
  await operation('导入资源', async () => {
    const indexed = indexUpload(files);
    if (!indexed.assets.length) throw new Error('请选择 GLB、GLTF、FBX、OBJ 或常用图像文件');
    const generation = projectGeneration;
    const imported = [], failures = [];
    // Make files accessible while the shared importer validates each resource.
    pendingUpload = { assets: indexed.assets, blobs: indexed.blobs };
    try {
      for (const asset of indexed.assets) {
        if (!active || generation !== projectGeneration) return;
        try {
          if (asset.type === 'model') await runtime.library.model(asset.id);
          else await runtime.library.texture(asset.id, 'srgb');
          imported.push(asset);
        } catch (error) { failures.push(`${asset.name} · ${error.message}`); }
      }
    } finally { pendingUpload = null; }
    if (!active || generation !== projectGeneration) return;
    if (imported.length) {
      // Keep edits performed during import and retain only referenced upload files.
      blobs = new Map([...blobs, ...indexed.blobs]);
      edit(next => next.assets.push(...imported));
      drawer.value = 'assets';
    } else runtime.library.prune(history.retainedAssetIds());
    for (const message of failures) issue(message);
    if (imported.length) notify(`已导入 ${imported.length} 项资源${failures.length ? ` · ${failures.length} 项失败，见诊断` : ''}${indexed.unsupported ? ` · 跳过 ${indexed.unsupported} 个不支持的文件` : ''}`);
  });
}
let pendingUpload = null;

function removeAsset(asset) {
  const inUse = project.value.nodes.some(node => node.assetId === asset.id ||
    Object.values(node.materials || {}).some(mat => Object.values(mat.textures || {}).includes(asset.id)));
  if (inUse) { issue('该资源仍被场景使用，请先移除对象上的引用'); return; }
  closePreview();
  edit(next => { next.assets = next.assets.filter(item => item.id !== asset.id); });
}
async function openPreview(asset) {
  closePreview();
  const generation = previewGeneration;
  previewTab.value = { asset, loading: true, error: '' };
  try {
    if (asset.type === 'texture') {
      const blob = blobs.get(asset.files[0].key);
      if (!blob) throw new Error('找不到贴图文件');
      previewUrl.value = URL.createObjectURL(blob);
    } else {
      const root = await runtime.library.model(asset.type === 'model' ? asset.id : null, asset.id);
      if (generation !== previewGeneration) return;
      previewTab.value.loading = false;
      await nextTick();
      if (generation === previewGeneration) stopPreview = previewModel(previewViewport.value, root);
    }
    if (generation === previewGeneration) previewTab.value.loading = false;
  } catch (error) {
    if (generation === previewGeneration) {
      previewTab.value.loading = false;
      previewTab.value.error = error.message;
    }
  }
}
function closePreview() {
  previewGeneration++;
  stopPreview?.(); stopPreview = null;
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value);
  previewUrl.value = '';
  previewTab.value = null;
}
function insertAsset(asset) {
  addObject(asset.type === 'primitive' ? asset.id : 'model', asset.type === 'model' ? asset : null);
  closePreview();
}
function snapshot() { return { ...project.value, camera: runtime?.getCamera() || project.value.camera }; }

function replaceProject(next, files) {
  projectGeneration++;
  closePreview();
  blobs = files;
  // An imported package can intentionally reuse IDs while supplying different bytes.
  runtime?.sync({ ...next, nodes: [], assets: [] });
  runtime?.library.prune(new Set());
  history.reset(next);
  selectedId.value = next.nodes.find(node => node.type !== 'group')?.id || null;
  show(next, false);
  runtime?.setCamera(next.camera);
  collapsed.value = new Set();
  if (sceneTree.value) sceneTree.value.scrollTop = 0;
  treeScroll.value = 0;
  dirty.value = false;
}
function newProject(starter = false) {
  if (dirty.value && !window.confirm('当前修改尚未保存。创建新场景？')) return;
  replaceProject(createProject(starter), new Map());
  dirty.value = true;
  notify(starter ? '已打开滨水示例' : '已新建场景');
}
async function save() {
  await operation('保存场景', async () => {
    const revision = project.value;
    await saveLocal(snapshot(), blobs);
    if (revision === project.value) dirty.value = false;
    notify('已保存到当前浏览器');
  });
}
async function restore() {
  if (dirty.value && !window.confirm('读取本地场景会替换当前未保存的修改。继续？')) return;
  await operation('读取场景', async () => {
    const previous = project.value;
    const saved = await loadLocal();
    if (!saved) throw new Error('当前浏览器还没有已保存的场景');
    if (previous !== project.value && !window.confirm('读取期间出现新修改。继续替换？')) return;
    replaceProject(saved.project, saved.blobs);
    notify('已打开本地场景');
  });
}
async function download() {
  await operation('导出场景包', async () => {
    await exportProject(snapshot(), blobs);
    notify('已导出含本地模型和贴图的场景包');
  });
}
async function uploadProject(event) {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file || dirty.value && !window.confirm('导入会替换当前未保存的修改。继续？')) return;
  await operation('导入场景包', async () => {
    const previous = project.value;
    const result = await importProject(file);
    if (previous !== project.value && !window.confirm('导入期间出现新修改。继续替换？')) return;
    replaceProject(result.project, result.blobs);
    dirty.value = true;
    notify('场景包已导入');
  });
}

async function uploadSettings(event) {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file) return;
  await operation('导入场景配置', async () => {
    const settings = await importSettings(file);
    changeSettings(settings);
    notify('已应用场景配置，可撤销');
  });
}
function downloadSettings() {
  exportSettings(project.value);
  notify('已导出地理、天空、云层和渲染配置');
}

function fuseModels() {
  edit(next => {
    for (const node of next.nodes.filter(node => node.type === 'model')) {
      node.fit = true;
      node.match = true;
    }
  });
  notify('已为全部模型启用地形贴合与影像色彩匹配');
}

function formatCoordinate(point) {
  return `${point.longitude.toFixed(6)}°，${point.latitude.toFixed(6)}°`;
}
function fillLocation(point) {
  if (!point) return;
  locate.value = { longitude: point.longitude.toFixed(7), latitude: point.latitude.toFixed(7), height: (point.height || 0).toFixed(2) };
}
function readLocation() {
  const { longitude, latitude, height } = locate.value;
  return readCoordinate({
    longitude: String(longitude).trim() ? Number(longitude) : NaN,
    latitude: String(latitude).trim() ? Number(latitude) : NaN, height: Number(height),
  });
}
function locateObject() {
  try {
    editNode(selectedId.value, { geo: readLocation(), fit: false });
    notify('已按经纬度和输入高程定位');
  }
  catch (error) { issue(error.message); }
}
function sampleLocation() {
  try {
    const point = readLocation();
    const height = runtime?.elevationAt(point.longitude, point.latitude);
    if (height == null) throw new Error('此点没有 DEM 高程，请先加载覆盖该位置的卫星地形');
    locate.value.height = height.toFixed(2);
    notify(`DEM 高程 ${height.toFixed(2)} m`);
  } catch (error) { issue(error.message); }
}
function onKey(event) {
  if (event.key === 'Escape' && previewTab.value) { closePreview(); return; }
  if (event.target.closest?.('input, select, textarea, [contenteditable]')) return;
  const key = event.key.toLowerCase();
  const modifier = event.metaKey || event.ctrlKey;
  if (modifier && ['z', 'y', 's', 'd', 'o'].includes(key)) {
    event.preventDefault();
    if (key === 'z') event.shiftKey ? redo() : undo();
    else if (key === 'y') redo();
    else if (key === 's') save();
    else if (key === 'o') { if (!busy.value) projectFile.value.click(); }
    else if (selectedId.value) duplicateNode(selectedId.value);
    return;
  }
  if (modifier || event.altKey) return;
  if (['w', 'e', 'r'].includes(key)) mode.value = { w: 'translate', e: 'rotate', r: 'scale' }[key];
  if (key === 'f' && selectedId.value) runtime?.frameObject(selectedId.value);
  if (key === 'delete' && selectedId.value) removeNode(selectedId.value);
}

onMounted(async () => {
  try {
    const saved = await loadLocal().catch(error => { issue(`本地存储读取失败 · ${error.message}`); return null; });
    if (!active) return;
    if (saved) {
      blobs = saved.blobs;
      history.reset(saved.project);
      project.value = saved.project;
      selectedId.value = saved.project.nodes.find(node => node.type !== 'group')?.id || null;
    }
    runtime = mountViewport(viewport.value, {
      issue, terrain: value => { terrain.value = value; }, stats: value => { stats.value = value; },
      select: id => selectNode(id, true), coordinate: value => { coordinate.value = value; },
      transform: editNode, changed: () => { materialVersion.value++; },
      blob: key => blobs.get(key) || pendingUpload?.blobs.get(key),
      asset: id => project.value.assets.find(asset => asset.id === id) || pendingUpload?.assets.find(asset => asset.id === id),
      assetProgress: value => { if (busy.value) progress.value = `${value.name} · ${value.label} ${value.percent}%`; },
    });
    runtime.sync(project.value);
    runtime.setSelection(selectedId.value, mode.value, space.value);
    fillLocation(runtime.getLocation(selectedId.value));
    materialVersion.value++;
    ready.value = true;
  } catch (error) {
    startupError.value = `无法启动 WebGL2 视口 · ${error.message}`;
  }
  window.addEventListener('keydown', onKey);
});
onUnmounted(() => {
  active = false;
  closePreview();
  runtime?.dispose();
  window.removeEventListener('keydown', onKey);
});
</script>

<template>
  <main class="editor">
    <header class="topbar">
      <div class="brand"><span aria-hidden="true">◇</span><div><strong>空间场景编辑器</strong><small>SPATIAL SCENE EDITOR</small></div></div>
      <label class="project-title"><span>场景</span><input aria-label="场景名称" v-model="projectNameDraft" maxlength="160" @change="edit(next => { next.name = projectNameDraft }); projectNameDraft = project.name" @keydown.enter="$event.target.blur()"><i :class="{ dirty }" :title="dirty ? '有未保存修改' : '当前场景'"></i></label>
      <div class="actions">
        <details class="menu">
          <summary>文件 <span aria-hidden="true">⌄</span></summary>
          <div>
            <button :disabled="!!busy || !ready" @click="newProject(); $event.target.closest('details').open = false">新建空场景</button>
            <button :disabled="!!busy || !ready" @click="newProject(true); $event.target.closest('details').open = false">打开滨水示例</button>
            <button :disabled="!!busy || !ready" @click="restore(); $event.target.closest('details').open = false">读取本地场景</button>
            <button :disabled="!!busy || !ready" @click="projectFile.click(); $event.target.closest('details').open = false">导入场景包</button>
            <button :disabled="!!busy || !ready" @click="download(); $event.target.closest('details').open = false">导出场景包</button>
            <button :disabled="!!busy || !ready" @click="settingsFile.click(); $event.target.closest('details').open = false">导入场景配置</button>
            <button :disabled="!!busy || !ready" @click="downloadSettings(); $event.target.closest('details').open = false">导出场景配置</button>
          </div>
        </details>
        <button title="撤销 Ctrl/⌘+Z" aria-label="撤销" :disabled="!canUndo" class="small-icon" @click="undo">↶</button>
        <button title="重做 Ctrl/⌘+Shift+Z" aria-label="重做" :disabled="!canRedo" class="small-icon" @click="redo">↷</button>
        <button class="primary" :disabled="!!busy || !ready" @click="save">保存场景</button>
      </div>
      <input ref="projectFile" type="file" accept=".json,application/json" hidden @change="uploadProject">
      <input ref="settingsFile" type="file" accept=".json,application/json" hidden @change="uploadSettings">
      <input ref="modelFiles" type="file" multiple hidden @change="upload">
      <input ref="folderFiles" type="file" webkitdirectory multiple hidden @change="upload">
    </header>

    <div class="workspace">
      <aside class="left-panel">
        <div class="tabs" aria-label="场景和资源">
          <button :class="{ current: drawer === 'scene' }" @click="drawer = 'scene'">场景树</button>
          <button :class="{ current: drawer === 'assets' }" @click="drawer = 'assets'">资源库</button>
        </div>
        <template v-if="drawer === 'scene'">
          <div class="pane-title"><h2>场景对象</h2><span>{{ counts.nodes }} 个</span></div>
          <div class="add-row">
            <select v-model="addType" aria-label="新增对象类型">
              <option v-for="(name, type) in PRIMITIVES" :key="type" :value="type">{{ name }}</option>
              <option value="group">空组</option><option value="water">水面</option>
            </select>
            <button :disabled="!ready" @click="addObject(addType)">＋ 添加</button>
          </div>
          <input v-model="filter" class="search" type="search" placeholder="搜索对象" aria-label="搜索对象">
          <div ref="sceneTree" class="tree scene-tree" @scroll.passive="treeScroll = $event.target.scrollTop">
            <div v-if="treeWindow.top" aria-hidden="true" :style="{ height: treeWindow.top + 'px' }"></div>
            <div v-for="{ node, depth, shown, expanded, hasChildren } in treeWindow.rows" :key="node.id" class="tree-row"
              :class="{ selected: selectedId === node.id, dimmed: !shown }" :style="{ '--indent': Math.min(depth, 7) * 12 + 'px' }">
              <button v-if="hasChildren" class="tree-action" :aria-label="expanded ? '折叠 ' + node.name : '展开 ' + node.name" :aria-expanded="expanded" @click="toggleBranch(node.id)">{{ expanded ? '⌄' : '›' }}</button>
              <span v-else class="tree-spacer"></span>
              <button class="tree-label" :title="node.name" @click="selectNode(node.id, true)" @dblclick="runtime?.frameObject(node.id)">
                <span class="type-icon" :class="node.type" aria-hidden="true">{{ { group: '▱', model: '◇', water: '≈' }[node.type] }}</span><span>{{ node.name }}</span>
              </button>
              <button class="tree-action visibility" :title="node.visible ? '隐藏' : '显示'" :aria-label="(node.visible ? '隐藏 ' : '显示 ') + node.name" @click="editNode(node.id, { visible: !node.visible })">{{ node.visible ? '◉' : '○' }}</button>
            </div>
            <div v-if="treeWindow.bottom" aria-hidden="true" :style="{ height: treeWindow.bottom + 'px' }"></div>
            <p v-if="!treeRows.length" class="empty">{{ filter ? '没有匹配的对象' : '场景为空。添加对象或从资源库放入模型。' }}</p>
          </div>
          <div class="pane-footer"><button :disabled="!selected" @click="duplicateNode(selectedId)">复制</button><button :disabled="!selected" @click="removeNode(selectedId)">删除</button></div>
        </template>
        <template v-else>
          <div class="pane-title"><h2>资源库</h2><span>{{ counts.assets }} 项导入</span></div>
          <div class="add-row"><button :disabled="!!busy || !ready" @click="modelFiles.click()">＋ 导入文件</button><button :disabled="!!busy || !ready" @click="folderFiles.click()">导入目录</button></div>
          <input v-model="searchAsset" class="search" type="search" placeholder="搜索资源" aria-label="搜索资源">
          <div class="tree catalog">
            <div v-for="asset in catalog" :key="asset.id" class="asset-row">
              <button class="asset-name" :title="'预览 ' + asset.name" @click="openPreview(asset)">
                <span class="type-icon" aria-hidden="true">{{ asset.type === 'texture' ? '▧' : '◇' }}</span>
                <span>{{ asset.name }}<small>{{ { texture: '贴图', model: '本地模型', primitive: '内置模型' }[asset.type] }}</small></span>
              </button>
              <button v-if="asset.type !== 'texture'" class="tree-action" :aria-label="'放入 ' + asset.name" @click="insertAsset(asset)">＋</button>
              <button v-if="asset.type !== 'primitive'" class="tree-action" :aria-label="'移除 ' + asset.name" @click="removeAsset(asset)">×</button>
            </div>
            <p v-if="!catalog.length" class="empty">没有匹配的资源</p>
          </div>
          <div class="pane-footer asset-help">GLB · GLTF · FBX · OBJ</div>
        </template>
      </aside>

      <section class="viewport" aria-label="编辑视口">
        <div ref="viewport" class="canvas-host"></div>
        <div class="viewport-toolbar">
          <div class="tool-group" aria-label="变换工具">
            <button v-for="([icon, label, shortcut], key) in modes" :key="key" :class="{ active: mode === key }"
              :title="label + ' · ' + shortcut" :aria-pressed="mode === key" @click="mode = key"><span aria-hidden="true">{{ icon }}</span><span>{{ label }}</span></button>
            <select v-model="space" aria-label="变换坐标空间"><option value="world">世界</option><option value="local">局部</option></select>
          </div>
          <div class="tool-group view-group">
            <select :value="view" aria-label="视角" @change="setView($event.target.value)">
              <option value="perspective">透视</option><option value="top">俯视</option><option value="north">北向</option><option value="east">东向</option>
            </select>
            <button title="聚焦所选对象 · F" :disabled="!selected" @click="runtime?.frameObject(selectedId)">聚焦</button>
            <button title="复位相机" @click="runtime?.setCamera(project.camera); view = 'perspective'">⌂</button>
          </div>
        </div>
        <div v-if="startupError || !ready" class="viewport-loading">{{ startupError || '正在启动三维视口…' }}</div>
        <div class="viewport-bottom">
          <button class="layer-chip" @click="inspector = 'geo'"><i :data-state="terrain.state"></i>{{ terrainLabel }}</button>
          <span v-if="positionText" class="coordinate-chip">WGS84 {{ positionText }}</span>
          <span v-if="terrain.state === 'ready'" class="attribution">{{ terrainAttribution }}</span>
        </div>
      </section>

      <aside class="right-panel" aria-label="属性面板">
        <div class="tabs inspector-tabs">
          <button :class="{ current: inspector === 'object' }" @click="inspector = 'object'">对象</button>
          <button v-for="(name, key) in panels" :key="key" :class="{ current: inspector === key }" @click="inspector = key">{{ name }}</button>
        </div>
        <div v-if="inspector === 'object'" class="inspector-body">
          <template v-if="selected">
            <div class="object-title"><span class="type-icon">{{ {model: '◇', group: '▱', water: '≈'}[selected.type] }}</span><div><strong>{{ selected.name }}</strong><small>{{ objectTypes[selected.type] }}</small></div></div>
            <details open class="inspector-section">
              <summary>变换</summary>
              <div class="section-content">
                <label class="field"><span>名称</span><input type="text" v-model="objectNameDraft" @change="editNode(selectedId, { name: objectNameDraft }); objectNameDraft = selected.name"></label>
                <label class="field"><span>父级</span><select v-memo="[groups, selected.parentId]" aria-label="父级" :value="selected.parentId || ''" @change="reparent">
                  <option value="">场景根节点</option><option v-for="group in groups" :key="group.id" :value="group.id">{{ group.name }}</option>
                </select></label>
                <label class="field"><span>可见</span><input type="checkbox" class="switch" :checked="selected.visible" @change="editNode(selectedId, { visible: $event.target.checked })"></label>
                <div v-for="[field, label] in poseFields" :key="field" class="axis-row">
                  <span>{{ label }}</span>
                  <label v-for="(axis, index) in ['X', 'Y', 'Z']" :key="axis"><b :class="axis.toLowerCase()">{{ axis }}</b><input :aria-label="label + ' ' + axis" type="number" step="0.01" v-model.number="poseDraft[field][index]" @change="poseChange(field, index, $event)" @keydown.enter="$event.target.blur()"></label>
                </div>
              </div>
            </details>
            <details v-if="selected.type === 'model'" open class="inspector-section">
              <summary>材质</summary>
              <div v-if="slots.length" class="section-content">
                <label class="field"><span>映射方式</span><select aria-label="映射方式" :value="selected.profile" @change="editNode(selectedId, { profile: $event.target.value })">
                  <option value="original">原始材质</option><option value="auto">自动识别</option>
                </select></label>
                <label class="field"><span>材质槽</span><select aria-label="材质槽" v-model.number="slotIndex"><option v-for="(slot, index) in slots" :key="index" :value="index">{{ slot.name }} · {{ index + 1 }}</option></select></label>
                <label class="field"><span>手动预设</span><select aria-label="手动预设" :value="materialValues.preset || ''" @change="updateMaterial('preset', $event.target.value)">
                  <option value="">随映射方式</option><option v-for="preset in MATERIAL_PRESETS" :key="preset.value" :value="preset.value">{{ preset.label }}</option>
                </select></label>
                <small class="detail">识别结果 · {{ MATERIAL_TYPE_LABELS[slots[slotIndex]?.autoType] }}</small>
                <Fields :fields="pbrFields" :values="materialValues" @change="updateMaterial" />
                <details class="nested"><summary>贴图通道</summary>
                  <label v-for="(name, slot) in TEXTURE_SLOTS" :key="slot" class="field"><span>{{ name }}</span><select :aria-label="name" :value="materialValues.textures?.[slot] || ''" @change="updateTexture(slot, $event.target.value)">
                    <option value="">沿用原贴图</option><option v-for="texture in textureAssets" :key="texture.id" :value="texture.id">{{ texture.name }}</option>
                  </select></label>
                </details>
                <button class="subtle" @click="resetMaterial">恢复此材质槽</button>
              </div>
              <p v-else class="empty">没有可编辑的材质槽。</p>
            </details>
            <details v-if="selected.type === 'water'" open class="inspector-section">
              <summary>水体</summary>
              <div class="section-content"><Fields :fields="SETTINGS.water" :values="selected.water" @change="(key, value) => editNode(selectedId, { water: { ...selected.water, [key]: value } })" /></div>
            </details>
            <details class="inspector-section">
              <summary>配准与融合</summary>
              <div class="section-content">
                <Fields v-if="selected.type === 'model'" :fields="fitFields" :values="selected" @change="(key, value) => editNode(selectedId, { [key]: value })" />
                <label class="field"><span>定位经度 °</span><input v-model="locate.longitude" type="number" step="0.0000001"></label>
                <label class="field"><span>定位纬度 °</span><input v-model="locate.latitude" type="number" step="0.0000001"></label>
                <label class="field"><span>定位高程 m</span><input v-model="locate.height" type="number" step="0.01"></label>
                <div class="button-row"><button @click="locateObject">定位</button><button @click="sampleLocation">采样高程</button></div>
                <button v-if="selected.geo" class="subtle" @click="editNode(selectedId, { ...runtime.reparent(selectedId, selected.parentId), geo: null })">解除地理定位</button>
              </div>
            </details>
          </template>
          <p v-else class="empty">选择场景对象以编辑属性。</p>
        </div>

        <div v-else-if="inspector === 'debug'" class="inspector-body">
          <div class="pane-title"><h2>渲染诊断</h2><span>WebGL2</span></div>
          <dl class="metrics">
            <div><dt>帧率</dt><dd>{{ stats.fps ?? '—' }} FPS</dd></div><div><dt>Draw calls</dt><dd>{{ stats.calls ?? '—' }}</dd></div>
            <div><dt>三角面</dt><dd>{{ stats.triangles?.toLocaleString() ?? '—' }}</dd></div><div><dt>纹理</dt><dd>{{ stats.textures ?? '—' }}</dd></div>
            <div><dt>分辨率</dt><dd>{{ stats.width ?? '—' }} × {{ stats.height ?? '—' }}</dd></div><div><dt>颜色缓冲</dt><dd>{{ stats.hdr ? 'HDR' : 'LDR' }}</dd></div>
          </dl>
          <div class="button-row diagnostic-actions"><button @click="paused = !paused">{{ paused ? '继续预览' : '暂停预览' }}</button><button @click="runtime?.retryRender(); paused = false">重试渲染</button></div>
          <div class="pane-title"><h2>日志</h2><button class="subtle" :disabled="!issues.length" @click="issues = []">清空</button></div>
          <ul v-if="issues.length" class="logs"><li v-for="item in issues" :key="item.message"><small>{{ item.time }}</small>{{ item.message }}</li></ul>
          <p v-else class="empty">暂无诊断信息。</p>
        </div>
        <div v-else class="inspector-body">
          <div class="pane-title"><h2>{{ { geo: '地理空间', sky: '太阳与大气', clouds: '体积云', render: '渲染设置' }[inspector] }}</h2></div>
          <div v-if="inspector === 'geo'" class="section-content settings-content">
            <Fields :fields="SETTINGS.geo" :values="project.geo" @change="(key, value) => changeSetting('geo', key, value)" />
            <p class="detail">X 向东、Y 向上、Z 向南。点击地面读取经纬度。</p>
            <p v-if="terrain.state === 'loading'" role="status">地形加载 {{ terrain.progress }}%</p>
            <p v-if="terrain.state === 'ready'" class="detail">{{ terrainLabel }}<br v-if="terrain.missing || terrain.gaps"><span v-if="terrain.missing || terrain.gaps">缺失 {{ terrain.missing }} 张瓦片、{{ terrain.gaps }} 个高程格点。</span></p>
            <p v-if="terrain.state === 'error'" class="error">{{ terrain.message }}</p>
            <button v-if="terrain.state === 'ready'" @click="fuseModels">融合全部模型</button>
            <button v-if="project.geo.enabled" @click="runtime?.retryTerrain()">重新请求瓦片</button>
          </div>
          <div v-else class="section-content settings-content">
            <Fields :fields="SETTINGS[inspector]" :values="project[inspector]" @change="(key, value) => changeSetting(inspector, key, value)" />
          </div>
        </div>
      </aside>
    </div>

    <footer class="statusbar">
      <div><i :class="{ online: ready && !paused }"></i><span>{{ paused ? '预览暂停' : ready ? '实时预览' : '视口待命' }}</span><span class="status-text" role="status">{{ progress || busy || status }}</span></div>
      <div><button v-if="issues.length" class="warn" @click="inspector = 'debug'">诊断 {{ issues.length }}</button><button @click="inspector = 'debug'">{{ stats.fps ?? '—' }} FPS</button><span>WebGL2</span></div>
    </footer>

    <div v-if="previewTab" class="modal-backdrop" @click.self="closePreview">
      <section class="preview-modal" role="dialog" aria-modal="true" aria-label="资源预览">
        <header><strong>{{ previewTab.asset.name }}</strong><button aria-label="关闭资源预览" @click="closePreview">×</button></header>
        <div ref="previewViewport" class="asset-preview">
          <img v-if="previewUrl" :src="previewUrl" :alt="previewTab.asset.name" @error="previewTab.error = '图像解码失败'">
          <p v-if="previewTab.loading || previewTab.error">{{ previewTab.error || '正在读取资源…' }}</p>
        </div>
        <footer><button @click="closePreview">关闭</button><button v-if="previewTab.asset.type !== 'texture'" class="primary" :disabled="previewTab.loading || !!previewTab.error" @click="insertAsset(previewTab.asset)">放入场景</button></footer>
      </section>
    </div>
  </main>
</template>
