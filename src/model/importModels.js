import { LoadingManager, TextureLoader } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js';
import { TGALoader } from 'three/examples/jsm/loaders/TGALoader.js';
import { DDSLoader } from 'three/examples/jsm/loaders/DDSLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { createFileIndex, createResourceResolver, LOCAL_RESOURCE_ROOT, ModelImportError } from './localFiles.js';
import { createResourceTracker } from './resources.js';
import { createImportLifecycle, guardDracoDecoder, guardKtx2Decoder, DEFAULT_IMPORT_TIMEOUT_MS } from './decoderLifecycle.js';

function gltfDocument(buffer, format) {
  if (format === 'gltf') return JSON.parse(new TextDecoder().decode(buffer));
  const view = new DataView(buffer);
  if (buffer.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67) {
    throw new ModelImportError('GLB 文件头无效，请重新导出 glTF 2.0 模型。', 'INVALID_MODEL');
  }
  if (view.getUint32(4, true) !== 2 || view.getUint32(8, true) !== buffer.byteLength) {
    throw new ModelImportError('GLB 版本或文件长度无效，请重新导出 glTF 2.0 模型。', 'INVALID_MODEL');
  }
  for (let offset = 12; offset + 8 <= buffer.byteLength;) {
    const length = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    offset += 8;
    if (offset + length > buffer.byteLength) throw new ModelImportError('GLB 数据不完整。', 'INVALID_MODEL');
    if (type === 0x4e4f534a) return JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, offset, length)));
    offset += length;
  }
  throw new ModelImportError('GLB 文件缺少场景信息。', 'INVALID_MODEL');
}

function preflightGltf(document, index, path, renderer) {
  for (const definition of [...(document.buffers || []), ...(document.images || [])]) {
    if (definition.uri) index.resolve(definition.uri, path);
  }
  const extensions = new Set([...(document.extensionsUsed || []), ...(document.extensionsRequired || [])]);
  if (extensions.has('KHR_texture_basisu') && !renderer) {
    throw new ModelImportError('KTX2 贴图需要已初始化的三维渲染器。', 'RENDERER_REQUIRED');
  }
  return extensions;
}

function releaseDecoders(context) {
  for (const guard of context.guards) guard.dispose();
  for (const decoder of context.decoders.splice(0)) {
    if (decoder instanceof KTX2Loader) {
      // Three increments its active-loader counter at initialization, not construction.
      // Wait for an in-flight initialization before releasing its generated worker URL.
      if (decoder.transcoderPending) decoder.transcoderPending.then(() => decoder.dispose(), () => decoder.dispose());
    } else {
      decoder.dispose();
      // A cancelled fetch may still create a DRACO worker URL after the first disposal.
      decoder.decoderPending?.then(() => decoder.dispose(), () => {});
    }
  }
}

function manageResources(resolver, progress, tracker) {
  const errors = [];
  const manager = new LoadingManager();
  let active = 0;
  let waiters = [];
  const itemStart = manager.itemStart.bind(manager);
  const itemEnd = manager.itemEnd.bind(manager);
  manager.itemStart = (url) => { active += 1; itemStart(url); };
  manager.itemEnd = (url) => {
    active -= 1;
    itemEnd(url);
    if (active === 0) {
      waiters.forEach((resolve) => resolve());
      waiters = [];
    }
  };
  manager.setURLModifier((url) => resolver.resolve(url));
  manager.onError = (url) => errors.push(resolver.label(url));
  manager.onProgress = (_url, loaded, total) => progress('resources', `读取材质与贴图 ${loaded}/${total}`, 30 + (loaded / total) * 55);
  for (const [pattern, loader] of [
    [/\.tga(?:[?#].*)?$/i, new TGALoader(manager)],
    [/\.dds(?:[?#].*)?$/i, new DDSLoader(manager)],
    // FBXLoader asks for a handler by extension before it sees an embedded image URL.
    [/\.(?:png|jpe?g|webp|gif|bmp|avif)(?:[?#].*)?$/i, new TextureLoader(manager)],
  ]) {
    const load = loader.load.bind(loader);
    loader.load = (...args) => tracker.track(load(...args));
    manager.addHandler(pattern, loader);
  }
  return {
    manager,
    async settled() {
      if (active > 0) await new Promise((resolve) => waiters.push(resolve));
      if (errors.length) throw new ModelImportError(`无法读取资源“${errors[0]}”。请检查贴图格式或重新导出模型。`, 'RESOURCE_LOAD_FAILED', { resources: errors });
    },
  };
}

function trackGltfResources(loader, tracker) {
  loader.register((parser) => {
    // Keep resources which resolve after a sibling dependency fails, too.
    const getDependency = parser.getDependency.bind(parser);
    parser.getDependency = (type, index) => getDependency(type, index).then(tracker.track);
    const loadGeometries = parser.loadGeometries.bind(parser);
    parser.loadGeometries = (primitives) => {
      const pending = loadGeometries(primitives);
      for (const cached of Object.values(parser.primitiveCache)) {
        cached.promise.then(tracker.track, () => {});
      }
      return pending.then(tracker.track);
    };
    if (parser.textureLoader) {
      const loadTexture = parser.textureLoader.load.bind(parser.textureLoader);
      parser.textureLoader.load = (...args) => tracker.track(loadTexture(...args));
    }
    return { name: 'LOCAL_IMPORT_RESOURCE_TRACKER' };
  });
}

async function loadObj(buffer, descriptor, index, manager, tracker) {
  const text = new TextDecoder().decode(buffer);
  const references = [...text.matchAll(/^\s*mtllib\s+(.+)$/gm)].map((match) => match[1].trim());
  const libraries = [];
  for (const reference of references) {
    const singleQuoted = /^(?:"[^"]+"|'[^']+')$/.test(reference) ? reference.slice(1, -1) : reference;
    try { libraries.push(index.resolve(singleQuoted, descriptor.path)); }
    catch (error) {
      const names = reference.match(/"[^"]+"|'[^']+'|\S+/g) || [];
      if (names.length < 2 || error.code !== 'MISSING_RESOURCE') throw error;
      for (const name of names) libraries.push(index.resolve(name.replace(/^['"]|['"]$/g, ''), descriptor.path));
    }
  }
  if (!libraries.length) {
    const sameStem = descriptor.path.replace(/\.obj$/i, '.mtl');
    if (index.entries.some((entry) => entry.path.toLowerCase() === sameStem.toLowerCase())) libraries.push(index.resolve(sameStem));
  }
  const creators = new Map();
  for (const library of new Set(libraries)) {
    const mtlText = await library.file.text();
    const directory = library.path.includes('/') ? library.path.slice(0, library.path.lastIndexOf('/') + 1) : '';
    const creator = new MTLLoader(manager).parse(mtlText, `${LOCAL_RESOURCE_ROOT}${directory}`);
    for (const [name, info] of Object.entries(creator.materialsInfo)) {
      // Use MTLLoader's own option parsing so preflight and actual texture URLs agree.
      for (const key of ['map_kd', 'map_ks', 'map_ke', 'norm', 'map_bump', 'bump', 'disp', 'map_d']) {
        if (info[key]) index.resolve(creator.getTextureParams(info[key], {}).url, library.path);
      }
      creators.set(name, creator);
    }
  }
  const loader = new OBJLoader(manager);
  if (libraries.length) {
    loader.setMaterials({
      create(name) {
        const creator = creators.get(name);
        if (!creator) throw new ModelImportError(`材质“${name}”未在所选 .mtl 文件中定义，请检查导出文件。`, 'MISSING_MATERIAL');
        return tracker.track(creator.create(name));
      },
    });
  }
  const root = loader.parse(text);
  tracker.track(root);
  return { root, animations: [] };
}

/**
 * files can be File[], FileList, or {file: File, path: string}[] from dropped directories.
 * A successfully returned root is owned by the caller. dispose() cancels pending imports and frees URL/decoder resources.
 */
export function createImportBatch(files, { assetBaseUrl = '/', renderer, onProgress = () => {}, timeoutMs = DEFAULT_IMPORT_TIMEOUT_MS } = {}) {
  const index = createFileIndex(files);
  const contexts = new Set();
  let disposed = false;
  const decoderBase = `${assetBaseUrl.replace(/\/+$/, '')}/`;
  const checkActive = () => { if (disposed) throw new ModelImportError('导入任务已取消。', 'CANCELLED'); };
  return {
    models: index.models,
    companionFiles: index.companionFiles,
    unsupportedFiles: index.unsupportedFiles,
    async loadModel(input) {
      const descriptor = index.models.find((entry) => entry === input || entry.file === input || entry.id === input?.id);
      if (!descriptor) throw new ModelImportError('请选择 GLB、GLTF、FBX 或 OBJ 模型文件。', 'UNSUPPORTED_MODEL');
      checkActive();
      let percent = 0;
      const progress = (phase, label, value, details = {}) => {
        percent = Math.max(percent, value);
        onProgress({ ...details, modelId: descriptor.id, name: descriptor.name, phase, label, percent });
      };
      const trustedUrls = ['basis_transcoder.js', 'basis_transcoder.wasm'].map((name) => `${decoderBase}basis/${name}`);
      const resolver = createResourceResolver(index, descriptor.path, { trustedUrls });
      const tracker = createResourceTracker();
      const loading = manageResources(resolver, progress, tracker);
      const lifecycle = createImportLifecycle({ timeoutMs, name: descriptor.name });
      const context = { resolver, manager: loading.manager, decoders: [], guards: [], lifecycle };
      const abortable = (promise) => lifecycle.wait(promise);
      contexts.add(context);
      try {
        progress('read', `读取 ${descriptor.name}`, 5);
        const buffer = await abortable(descriptor.file.arrayBuffer());
        checkActive();
        if (!buffer.byteLength) throw new ModelImportError('模型文件为空。', 'INVALID_MODEL');
        progress('parse', '解析模型与材质', 20);
        let result;
        const base = `${LOCAL_RESOURCE_ROOT}${descriptor.path.includes('/') ? descriptor.path.slice(0, descriptor.path.lastIndexOf('/') + 1) : ''}`;
        if (descriptor.format === 'gltf' || descriptor.format === 'glb') {
          const document = gltfDocument(buffer, descriptor.format);
          const extensions = preflightGltf(document, index, descriptor.path, renderer);
          const loader = new GLTFLoader(loading.manager);
          loader.setMeshoptDecoder(MeshoptDecoder);
          if (extensions.has('KHR_draco_mesh_compression')) {
            const decoderManager = new LoadingManager();
            decoderManager.onStart = () => progress('decode', '初始化 DRACO 压缩解码器', 22);
            decoderManager.onProgress = (_url, loaded, total) => progress('decode', `读取 DRACO 解码器 ${loaded}/${total}`, 24);
            const draco = new DRACOLoader(decoderManager).setDecoderPath(`${decoderBase}draco/gltf/`).setWorkerLimit(2);
            const total = (document.meshes || []).flatMap((mesh) => mesh.primitives || []).filter((primitive) => primitive.extensions?.KHR_draco_mesh_compression).length;
            progress('decode', `准备解码 ${total} 个压缩几何体`, 21, { decoded: 0, total });
            context.guards.push(guardDracoDecoder(draco, {
              onFailure: lifecycle.fail,
              total,
              onProgress: ({ decoded }) => progress('decode', `解码几何 ${decoded}/${total}`, 25 + Math.min(1, decoded / Math.max(1, total)) * 40, { decoded, total }),
            }));
            context.decoders.push(draco);
            loader.setDRACOLoader(draco);
          }
          if (extensions.has('KHR_texture_basisu') && renderer) {
            const ktx2 = new KTX2Loader(loading.manager).setTranscoderPath(`${decoderBase}basis/`).setWorkerLimit(2).detectSupport(renderer);
            context.guards.push(guardKtx2Decoder(ktx2, { onFailure: lifecycle.fail }));
            context.decoders.push(ktx2);
            loader.setKTX2Loader(ktx2);
          }
          trackGltfResources(loader, tracker);
          const gltf = await abortable(loader.parseAsync(descriptor.format === 'gltf' ? JSON.stringify(document) : buffer, base));
          result = { root: gltf.scene, animations: gltf.animations || [] };
          tracker.track(result.root);
          // glTF may declare additional scenes. The viewer displays the selected default scene.
          for (const scene of gltf.scenes || []) tracker.track(scene);
        } else if (descriptor.format === 'obj') {
          result = await abortable(loadObj(buffer, descriptor, index, loading.manager, tracker));
        } else {
          const root = new FBXLoader(loading.manager).parse(buffer, base);
          tracker.track(root);
          result = { root, animations: root.animations || [] };
        }
        await abortable(loading.settled());
        checkActive();
        let hasGeometry = false;
        result.root.traverse((object) => { if (object.geometry?.attributes?.position?.count) hasGeometry = true; });
        if (!hasGeometry) throw new ModelImportError('模型中没有可显示的几何体，请检查导出内容。', 'EMPTY_MODEL');
        progress('complete', `${descriptor.name} 导入完成`, 100);
        tracker.retain(result.root);
        return result;
      } catch (error) {
        tracker.fail();
        context.manager.abort?.();
        for (const decoder of context.decoders) decoder.manager?.abort?.();
        if (disposed) throw new ModelImportError('导入任务已取消。', 'CANCELLED');
        if (error instanceof ModelImportError) throw error;
        throw new ModelImportError(`${descriptor.name} 导入失败：${error.message || '文件格式或内容无效'}`, 'IMPORT_FAILED', { cause: error });
      } finally {
        lifecycle.dispose();
        resolver.dispose();
        releaseDecoders(context);
        contexts.delete(context);
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const context of contexts) {
        context.lifecycle.cancel();
        context.manager.abort?.();
        context.resolver.dispose();
      }
    },
  };
}
