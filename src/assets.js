import * as THREE from 'three';
import { clone as cloneSkeleton } from 'three/addons/utils/SkeletonUtils.js';
import { createImportBatch } from './model/importModels.js';
import { createFileIndex } from './model/localFiles.js';
import { disposeObject } from './model/resources.js';
import { prepareModelMaterials, disposeMaterialEntries } from './model/materials.js';
import { makeId } from './project.js';

const baseUrl = new URL(import.meta.env.BASE_URL, location.href).href;
const supportedImage = /\.(png|jpe?g|webp|gif|bmp|avif)$/i;
const material = (color, roughness = .6, metalness = .12) => new THREE.MeshStandardMaterial({ color, roughness, metalness });

function addBox(group, name, size, position, surface) {
  const part = new THREE.Mesh(new THREE.BoxGeometry(...size), surface);
  part.name = name;
  part.position.set(...position);
  group.add(part);
}

function primitive(kind) {
  if (kind === 'tree') {
    const group = new THREE.Group();
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(.18, .36, 4.8, 9), material('#604735', .95, 0));
    trunk.name = '树干';
    trunk.position.y = 2.4;
    group.add(trunk);
    const colors = ['#425d34', '#587743', '#708e49'];
    for (const [index, [x, y, z, radius]] of [[0, 5.4, 0, 2.2], [-1.1, 4.9, .4, 1.5], [1, 5, -.55, 1.55], [.1, 6.5, -.2, 1.35]].entries()) {
      const leaves = new THREE.Mesh(new THREE.IcosahedronGeometry(radius, 1), material(colors[index % colors.length], .95, 0));
      leaves.name = '树叶';
      leaves.position.set(x, y, z);
      group.add(leaves);
    }
    return group;
  }
  if (kind === 'pool') {
    const group = new THREE.Group();
    const concrete = material('#d1c6ae', .82, 0);
    addBox(group, '池底', [34.6, .11, 23.6], [0, .055, 0], material('#8cb4ab', .94, 0));
    for (const direction of [-1, 1]) {
      addBox(group, '东西池岸', [34.62, .72, .31], [0, .36, direction * 11.65], concrete);
      addBox(group, '南北池岸', [.31, .72, 23.02], [direction * 17.15, .36, 0], concrete);
    }
    return group;
  }
  if (kind === 'deck' || kind === 'pavilion') {
    const group = new THREE.Group();
    const base = material('#a28f76', .85, 0);
    const timber = material('#784b35', .66, 0);
    const trim = material('#2e3739', .34, .48);
    if (kind === 'deck') {
      addBox(group, '混凝土平台', [15, .25, 10], [0, .125, 0], base);
      for (let i = 0; i < 23; i++) addBox(group, '铺板', [14.94, .12, .411], [0, .31, i * .43 - 4.73], timber);
      return group;
    }
    const glass = new THREE.MeshPhysicalMaterial({ color: '#8fb9b6', metalness: .18, roughness: .14, transparent: true, opacity: .45, depthWrite: false });
    addBox(group, '底座', [14, .45, 8], [0, .225, 0], base);
    addBox(group, '主屋面', [14.8, .48, 8.7], [0, 5.6, 0], trim);
    addBox(group, '屋面面层', [13.6, .15, 7.8], [0, 5.88, 0], base);
    addBox(group, '后窗', [12.3, 4.6, .12], [0, 2.75, -3.2], glass);
    addBox(group, '侧窗', [.12, 4.6, 5.95], [-6.1, 2.75, -.2], glass);
    for (const x of [-6.2, -2.1, 2.1, 6.2]) {
      for (const z of [-3.2, 3.2]) addBox(group, '木柱', [.38, 5.15, .38], [x, 2.95, z], timber);
    }
    for (let i = 0; i < 11; i++) addBox(group, '遮阳格栅', [.23, .24, 10.8], [i * .48 + 2.9, 5.3, .5], timber);
    return group;
  }
  const geometry = kind === 'sphere' ? new THREE.SphereGeometry(2, 40, 24)
    : kind === 'cylinder' ? new THREE.CylinderGeometry(1.75, 1.75, 4, 32) : new THREE.BoxGeometry(4, 4, 4);
  const mesh = new THREE.Mesh(geometry.translate(0, 2, 0), material('#a5b5b0'));
  mesh.name = '默认材质';
  return mesh;
}

export function indexUpload(files) {
  const index = createFileIndex(files);
  const entries = new Map();
  const blobs = new Map();
  for (const entry of [...index.models, ...index.companionFiles]) {
    if (entries.has(entry.path)) throw new Error(`存在重复资源路径 ${entry.path}`);
    const key = makeId();
    entries.set(entry.path, { key, path: entry.path });
    blobs.set(key, entry.file);
  }
  const references = [...entries.values()];
  const newAsset = (entry, type, files) => ({ id: makeId(), name: entry.name, type, path: entry.path, files });
  const assets = [
    ...index.models.map(entry => newAsset(entry, 'model', references.filter(file =>
      file.path === entry.path || !index.models.some(model => model.path === file.path)))),
    ...index.companionFiles.filter(entry => supportedImage.test(entry.path)).map(entry => newAsset(entry, 'texture', [entries.get(entry.path)])),
  ];
  return { assets, blobs, unsupported: index.unsupportedFiles.length };
}

export function createAssetLibrary(renderer, getBlob, getAsset, onProgress) {
  const models = new Map(), textures = new Map(), builtins = new Map(), batches = new Set();
  let disposed = false;
  function file({ key, path }) {
    const blob = getBlob(key);
    if (!blob) throw new Error(`找不到文件 ${path}`);
    return { path, file: new File([blob], path.split('/').at(-1), { type: blob.type }) };
  }
  async function parse(files, path) {
    const batch = createImportBatch(files, { assetBaseUrl: baseUrl, renderer, onProgress });
    batches.add(batch);
    try {
      const descriptor = batch.models.find(entry => entry.path === path);
      const { root } = await batch.loadModel(descriptor);
      if (disposed) { disposeObject(root); throw new Error('资源加载已取消'); }
      return root;
    } finally {
      batches.delete(batch);
      batch.dispose();
    }
  }
  function model(assetId, kind) {
    if (!assetId) {
      if (!builtins.has(kind)) {
        const task = Promise.resolve(primitive(kind));
        builtins.set(kind, task);
        task.catch(() => { if (builtins.get(kind) === task) builtins.delete(kind); });
      }
      return builtins.get(kind);
    }
    if (!models.has(assetId)) {
      const asset = getAsset(assetId);
      if (!asset) throw new Error('找不到模型资源');
      const task = parse(asset.files.map(file), asset.path);
      models.set(assetId, task);
      task.catch(() => { if (models.get(assetId) === task) models.delete(assetId); });
    }
    return models.get(assetId);
  }
  function texture(assetId, colorSpace, flipY = true) {
    const key = `${assetId}:${colorSpace}:${flipY}`;
    if (!textures.has(key)) {
      const entry = getAsset(assetId)?.files[0];
      const blob = entry && getBlob(entry.key);
      if (!blob) throw new Error('找不到贴图文件');
      const url = URL.createObjectURL(blob);
      const task = new THREE.TextureLoader().loadAsync(url).then(texture => {
        texture.colorSpace = colorSpace;
        texture.flipY = flipY;
        return texture;
      }).finally(() => URL.revokeObjectURL(url));
      textures.set(key, task);
      task.catch(() => { if (textures.get(key) === task) textures.delete(key); });
    }
    return textures.get(key);
  }
  async function instantiate(assetId, kind) {
    const template = await model(assetId, kind);
    const root = cloneSkeleton(template);
    // prepareModelMaterials owns its variants. Originals and textures belong to the template.
    root.traverse(object => {
      if (!object.isMesh) return;
      object.castShadow = true;
      object.receiveShadow = true;
    });
    const entries = prepareModelMaterials(root);
    return { root, entries, dispose() {
      disposeMaterialEntries(entries);
      root.traverse(object => { if (object.isSkinnedMesh) object.skeleton.dispose(); });
      root.removeFromParent();
    } };
  }
  function release(cache, key, dispose) {
    const task = cache.get(key);
    cache.delete(key);
    task?.then(dispose, () => {});
  }
  return {
    model, texture, instantiate,
    prune(ids) {
      for (const key of models.keys()) if (!ids.has(key)) release(models, key, disposeObject);
      for (const key of textures.keys()) if (!ids.has(key.split(':')[0])) release(textures, key, value => value.dispose());
    },
    dispose() {
      disposed = true;
      for (const batch of batches) batch.dispose();
      for (const [cache, close] of [[models, disposeObject], [builtins, disposeObject], [textures, value => value.dispose()]]) {
        for (const key of cache.keys()) release(cache, key, close);
      }
    },
  };
}
