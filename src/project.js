import { MATERIAL_PRESET_BY_ID } from './model/materialPresets.js';

export const VERSION = 1;
export const PRIMITIVES = { pavilion: '观景亭', deck: '平台', pool: '水池围边', box: '立方体', sphere: '球体', cylinder: '圆柱', tree: '示例阔叶树' };
export const TEXTURE_SLOTS = { map: '基础色', normalMap: '法线', roughnessMap: '粗糙度', metalnessMap: '金属度', aoMap: '环境遮蔽', emissiveMap: '自发光' };

export const SETTINGS = {
  geo: [
    ['enabled', '卫星地形', false], ['longitude', '经度 °', 0, -180, 180, .000001],
    ['latitude', '纬度 °', 35, -85, 85, .000001], ['radius', '半径 m', 650, 100, 5000, 10],
    ['zoom', '影像级别', 17, 12, 19, 1], ['exaggeration', '高程倍率', 1, .1, 5, .1],
    ['balance', '影像色彩匹配', .65, 0, 1, .01],
  ],
  sky: [
    ['hour', '当地太阳时', 15.5, 0, 24, .1], ['date', '日期', '2026-06-21', 'date'],
    ['turbidity', '大气浊度', 3.2, 1, 20, .1], ['rayleigh', '瑞利散射', 1.75, .1, 4, .05],
    ['mie', '米氏散射', .004, 0, .03, .001], ['sun', '太阳强度', 2.35, 0, 8, .05],
    ['color', '天空色调', '#b1d7fb', 'color'], ['ambient', '环境光强度', .85, 0, 3, .05],
  ],
  clouds: [
    ['enabled', '体积云', true], ['base', '云底高度 m', 215, 25, 12000, 5],
    ['thickness', '云层厚度 m', 170, 20, 6000, 5], ['coverage', '覆盖率', .56, 0, 1, .01],
    ['density', '密度', .9, 0, 2, .01], ['direction', '风向 °', 65, 0, 360, 1],
    ['speed', '风速 m/s', 3, 0, 50, .1],
  ],
  render: [
    ['quality', '画质', 'balanced', { performance: '流畅', balanced: '均衡', detailed: '精细' }],
    ['shadows', '实时阴影', true], ['exposure', '曝光', 1.05, .15, 3, .01],
    ['tone', '色调映射', 'aces', { aces: 'ACES Filmic', agx: 'AgX', neutral: 'Neutral', none: '线性' }],
    ['fog', '雾密度', .00018, 0, .03, .0001], ['fogColor', '雾颜色', '#a4bbc7', 'color'],
    ['bloom', '泛光强度', .08, 0, 1.5, .01], ['grid', '编辑网格', true],
  ],
  water: [
    ['width', '宽度 m', 34, .1, 5000, .1], ['length', '长度 m', 23, .1, 5000, .1],
    ['color', '水色', '#3a8f8e', 'color'], ['waves', '波浪强度', .55, 0, 2, .01],
    ['wavelength', '波长 m', 3.8, .15, 50, .05], ['speed', '流速 m/s', .75, 0, 10, .05],
    ['direction', '流向 °', 55, 0, 360, 1], ['reflection', '反射', .72, 0, 1, .01],
    ['refraction', '折射', .8, 0, 1, .01],
  ],
};

export const defaultsFor = fields => Object.fromEntries(fields.map(([key, , value]) => [key, value]));
const bounded = (value, fallback, min, max) => typeof value === 'number' && Number.isFinite(value)
  ? Math.max(min, Math.min(max, value)) : fallback;
const text = (value, fallback = '') => typeof value === 'string' && value.trim() ? value.trim().slice(0, 160) : fallback;
const color = (value, fallback) => /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
const idPattern = /^[a-z\d][a-z\d_-]{0,99}$/i;
const validId = value => typeof value === 'string' && idPattern.test(value);

function readFields(fields, input) {
  return Object.fromEntries(fields.map(([key, , fallback, minimum, maximum]) => {
    const value = input?.[key];
    if (typeof fallback === 'boolean') return [key, typeof value === 'boolean' ? value : fallback];
    if (typeof fallback === 'number') return [key, bounded(value, fallback, minimum, maximum)];
    if (minimum === 'color') return [key, color(value, fallback)];
    if (minimum === 'date') return [key, typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
      && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value ? value : fallback];
    return [key, typeof value === 'string' && Object.hasOwn(minimum, value) ? value : fallback];
  }));
}

export function makeId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function createNode(type, options = {}) {
  return {
    id: options.id || makeId(), type, name: '对象', parentId: null, visible: true,
    position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1],
    fit: false, slope: false, match: false, offset: 0, geo: null,
    ...(type === 'model' ? { assetId: null, primitive: 'box', materials: {}, profile: 'original' } : {}),
    ...(type === 'water' ? { water: defaultsFor(SETTINGS.water) } : {}),
    ...options,
  };
}

export function createProject(starter = true) {
  const nodes = [];
  if (starter) {
    const group = createNode('group', { id: 'shore', name: '滨水建筑组' });
    const model = (id, name, primitive, position, scale, rotation = [0, 0, 0]) =>
      createNode('model', { id, name, primitive, position, scale, rotation, parentId: group.id,
        fit: true, offset: position[1], match: true });
    nodes.push(group,
      model('pavilion', '观景亭', 'pavilion', [-8, .39, -6.5], [1.18, 1.05, 1.1]),
      model('boardwalk', '滨水平台', 'deck', [-3, .01, -5], [2.9, 1, 2.25]),
      model('annex', '临水廊架', 'pavilion', [14.5, .39, -10], [.7, .7, .78], [0, -90, 0]),
      model('pool', '水池围边', 'pool', [4, .015, 12], [1, 1, 1]),
      createNode('water', { id: 'water', name: '景观水池', position: [4, .62, 12] }),
      createNode('model', { id: 'tree-1', name: '西侧阔叶树', primitive: 'tree', fit: true, position: [-27, 0, -3], scale: [.82, .82, .82] }),
      createNode('model', { id: 'tree-2', name: '东侧阔叶树', primitive: 'tree', fit: true, position: [30, 0, -9], scale: [1.1, 1.1, 1.1] }),
      createNode('model', { id: 'tree-3', name: '北侧阔叶树', primitive: 'tree', fit: true, position: [-19, 0, -20] }));
  }
  return {
    version: VERSION, name: starter ? '滨水场景' : '未命名场景', nodes, assets: [],
    ...Object.fromEntries(Object.entries(SETTINGS).filter(([key]) => key !== 'water').map(([key, fields]) => [key, defaultsFor(fields)])),
    camera: { position: [50, 23, 65], target: [0, 5.5, 0] },
  };
}

function readVector(input, fallback, min = -100000, max = 100000) {
  return fallback.map((value, index) => bounded(input?.[index], value, min, max));
}

export function readCoordinate(input) {
  if (!Number.isFinite(input?.longitude) || !Number.isFinite(input?.latitude)
    || Math.abs(input.longitude) > 180 || Math.abs(input.latitude) > 85.05112878) {
    throw new Error('经纬度无效。经度范围 ±180°，纬度范围 ±85.05112878°');
  }
  return {
    longitude: input.longitude, latitude: input.latitude,
    height: bounded(input.height, 0, -12000, 100000),
  };
}

function readAssets(input) {
  const ids = new Set();
  return input.map(asset => {
    if (!validId(asset?.id) || ids.has(asset.id) || !['model', 'texture'].includes(asset.type)
      || !Array.isArray(asset.files) || !asset.files.length) throw new Error('资源清单无效');
    ids.add(asset.id);
    const paths = new Set();
    const files = asset.files.map(file => {
      if (!validId(file?.key) || typeof file.path !== 'string' || !file.path || file.path.length > 1024
        || paths.has(file.path) || /[:\\\0]/.test(file.path) || file.path.split('/').some(part => !part || part === '.' || part === '..')) {
        throw new Error('资源文件路径无效');
      }
      paths.add(file.path);
      return { key: file.key, path: file.path };
    });
    if (!paths.has(asset.path) || (asset.type === 'texture' && files.length !== 1)) throw new Error('资源入口缺失');
    return { id: asset.id, name: text(asset.name, asset.path), type: asset.type, path: asset.path, files };
  });
}

function readMaterials(value, textures) {
  const result = {};
  for (const [key, item] of Object.entries(value || {})) {
    if (!/^\d{1,7}$/.test(key) || !item || typeof item !== 'object') continue;
    const material = {};
    if (typeof item.preset === 'string' && Object.hasOwn(MATERIAL_PRESET_BY_ID, item.preset)) material.preset = item.preset;
    if (color(item.color)) material.color = item.color;
    for (const [field, limit] of [['roughness', 1], ['metalness', 1], ['emissiveIntensity', 10]]) {
      if (Number.isFinite(item[field])) material[field] = bounded(item[field], 0, 0, limit);
    }
    material.textures = Object.fromEntries(Object.keys(TEXTURE_SLOTS).filter(slot => textures.has(item.textures?.[slot]))
      .map(slot => [slot, item.textures[slot]]));
    result[key] = material;
  }
  return result;
}

function readNode(item, textures, previous) {
  const node = createNode(item.type, {
    id: item.id, name: text(item.name, '对象'), parentId: item.parentId ?? null, visible: item.visible !== false,
    position: readVector(item.position, [0, 0, 0]), rotation: readVector(item.rotation, [0, 0, 0], -36000, 36000),
    scale: readVector(item.scale, [1, 1, 1], .0001, 10000),
    fit: item.type === 'model' && item.fit === true, slope: item.slope === true, match: item.match === true,
    offset: bounded(item.offset, 0, -10000, 10000), geo: item.geo ? readCoordinate(item.geo) : null,
  });
  if (node.type === 'model') {
    node.assetId = item.assetId ?? null;
    node.primitive = Object.hasOwn(PRIMITIVES, item.primitive) ? item.primitive : 'box';
    node.profile = item.profile === 'auto' ? 'auto' : 'original';
    node.materials = previous && item.materials === previous.materials ? previous.materials : readMaterials(item.materials, textures);
  }
  if (node.type === 'water') node.water = readFields(SETTINGS.water, item.water);
  return node;
}

export function normalizeProject(raw) {
  if (raw?.version !== VERSION || !Array.isArray(raw.nodes) || !Array.isArray(raw.assets)) throw new Error('场景格式或版本不受支持');
  const base = createProject(false);
  const assets = readAssets(raw.assets);
  const models = new Set(assets.filter(asset => asset.type === 'model').map(asset => asset.id));
  const textures = new Set(assets.filter(asset => asset.type === 'texture').map(asset => asset.id));
  const byId = new Map();
  const nodes = raw.nodes.map(item => {
    if (!validId(item?.id) || byId.has(item.id) || !['group', 'model', 'water'].includes(item.type)) throw new Error('场景对象 ID 或类型无效');
    const node = readNode(item, textures);
    if (node.assetId != null && !models.has(node.assetId)) throw new Error(`模型资源缺失：${node.name}`);
    byId.set(node.id, node);
    return node;
  });
  const validated = new Set([null]);
  for (const node of nodes) {
    const path = new Set();
    for (let id = node.id; !validated.has(id); id = byId.get(id).parentId) {
      if (path.has(id) || !byId.has(id)) throw new Error('场景层级包含无效引用或循环');
      path.add(id);
    }
    for (const id of path) validated.add(id);
  }
  const settings = Object.fromEntries(Object.entries(SETTINGS).filter(([key]) => key !== 'water')
    .map(([key, fields]) => [key, readFields(fields, raw[key])]));
  return {
    version: VERSION, name: text(raw.name, base.name), nodes, assets, ...settings,
    camera: {
      position: readVector(raw.camera?.position, base.camera.position),
      target: readVector(raw.camera?.target, base.camera.target),
    },
  };
}

export function descendants(nodes, id) {
  const children = new Map();
  for (const node of nodes) {
    if (!children.has(node.parentId)) children.set(node.parentId, []);
    children.get(node.parentId).push(node.id);
  }
  const ids = new Set([id]);
  for (const child of ids) {
    for (const descendant of children.get(child) || []) ids.add(descendant);
  }
  return ids;
}

function patchNode(project, id, patch) {
  const index = project.nodes.findIndex(node => node.id === id);
  if (index < 0) throw new Error('场景对象不存在');
  const previous = project.nodes[index];
  for (const key of ['id', 'type', 'parentId', 'assetId', 'primitive']) {
    if (Object.hasOwn(patch, key) && patch[key] !== previous[key]) throw new Error('场景结构需要完整校验');
  }
  const textures = Object.hasOwn(patch, 'materials') && new Set(project.assets.filter(asset => asset.type === 'texture').map(asset => asset.id));
  const node = readNode({ ...previous, ...patch }, textures, previous);
  let changed = false;
  for (const [key, value] of Object.entries(node)) {
    const old = previous[key];
    if (value === old) continue;
    if (value && typeof value === 'object' && JSON.stringify(value) === JSON.stringify(old)) node[key] = old;
    else changed = true;
  }
  if (!changed) return project;
  const nodes = project.nodes.slice();
  nodes[index] = node;
  return { ...project, nodes };
}

export function createHistory(initial, limit = 70) {
  let current = initial;
  const undo = [], redo = [];
  function push(next) {
    if (current === next) return current;
    undo.push(current);
    if (undo.length > limit) undo.shift();
    redo.length = 0;
    return current = next;
  }
  function retainedAssets() {
    return [...new Set([current, ...undo, ...redo].map(project => project.assets))].flat();
  }
  return {
    get value() { return current; },
    get canUndo() { return undo.length > 0; },
    get canRedo() { return redo.length > 0; },
    commit(next) {
      return JSON.stringify(current) === JSON.stringify(next) ? current : push(next);
    },
    commitNode(id, patch) { return push(patchNode(current, id, patch)); },
    commitSettings(patch) {
      const next = { ...current };
      for (const key of ['geo', 'sky', 'clouds', 'render']) {
        if (!Object.hasOwn(patch, key)) continue;
        const settings = readFields(SETTINGS[key], { ...current[key], ...patch[key] });
        if (JSON.stringify(settings) !== JSON.stringify(current[key])) next[key] = settings;
      }
      return ['geo', 'sky', 'clouds', 'render'].some(key => current[key] !== next[key]) ? push(next) : current;
    },
    undo() { if (undo.length) { redo.push(current); current = undo.pop(); } return current; },
    redo() { if (redo.length) { undo.push(current); current = redo.pop(); } return current; },
    reset(next) { undo.length = redo.length = 0; return current = next; },
    retainedAssetIds() {
      return new Set(retainedAssets().map(asset => asset.id));
    },
    retainedFileKeys() {
      return new Set(retainedAssets().flatMap(asset => asset.files.map(file => file.key)));
    },
  };
}
