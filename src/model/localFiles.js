const MODEL_EXTENSIONS = new Set(['glb', 'gltf', 'fbx', 'obj']);
const COMPANION_EXTENSIONS = new Set(['mtl', 'bin', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tga', 'ktx2', 'dds', 'avif']);
export const LOCAL_RESOURCE_ROOT = '/__model_studio_local__/';

export class ModelImportError extends Error {
  constructor(message, code = 'IMPORT_FAILED', details = {}) {
    super(message);
    this.name = 'ModelImportError';
    this.code = code;
    Object.assign(this, details);
  }
}

export function fileExtension(path) {
  return path.split('.').pop().toLowerCase();
}

function normalizePath(value) {
  const segments = [];
  for (const segment of value.replace(/\\/g, '/').normalize('NFC').split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (!segments.length) throw new ModelImportError('资源路径超出所选文件夹，请重新导出模型及其贴图。', 'INVALID_PATH');
      segments.pop();
    } else {
      segments.push(segment);
    }
  }
  return segments.join('/');
}

export function createFileIndex(files) {
  const entries = Array.from(files, (input, index) => {
    const file = input.file || input;
    const path = normalizePath(input.path || file.webkitRelativePath || file.name || `file-${index}`);
    return { id: `model-${index}`, file, path, name: file.name || path.split('/').pop(), format: fileExtension(path), size: file.size || 0 };
  });
  const paths = new Map();
  const foldedPaths = new Map();
  const basenames = new Map();
  for (const entry of entries) {
    for (const [map, key] of [[paths, entry.path], [foldedPaths, entry.path.toLowerCase()], [basenames, entry.path.split('/').pop().toLowerCase()]]) {
      const matches = map.get(key) || [];
      matches.push(entry);
      map.set(key, matches);
    }
  }
  function unique(matches, reference) {
    if (!matches?.length) return null;
    if (matches.length > 1) {
      throw new ModelImportError(`资源“${reference}”对应多个同名文件，请通过“上传文件夹”保留目录结构。`, 'AMBIGUOUS_RESOURCE', { reference, paths: matches.map((entry) => entry.path) });
    }
    return matches[0];
  }
  return {
    entries,
    models: entries.filter((entry) => MODEL_EXTENSIONS.has(entry.format)),
    companionFiles: entries.filter((entry) => COMPANION_EXTENSIONS.has(entry.format)),
    unsupportedFiles: entries.filter((entry) => !MODEL_EXTENSIONS.has(entry.format) && !COMPANION_EXTENSIONS.has(entry.format)),
    resolve(reference, sourcePath = '') {
      if (typeof reference !== 'string' || !reference.trim()) throw new ModelImportError('模型包含空资源路径。', 'INVALID_PATH');
      if (/^data:/i.test(reference)) return null;
      if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(reference)) {
        throw new ModelImportError(`资源“${reference}”指向外部地址。请下载到模型文件夹后一起上传。`, 'EXTERNAL_RESOURCE', { reference });
      }
      let decoded;
      try { decoded = decodeURIComponent(reference.split(/[?#]/, 1)[0]); }
      catch { throw new ModelImportError(`资源“${reference}”的路径编码无效。`, 'INVALID_PATH', { reference }); }
      const isVirtual = decoded.startsWith(LOCAL_RESOURCE_ROOT);
      const sourceDirectory = sourcePath.includes('/') ? sourcePath.slice(0, sourcePath.lastIndexOf('/') + 1) : '';
      const path = normalizePath(isVirtual ? decoded.slice(LOCAL_RESOURCE_ROOT.length) : sourceDirectory + decoded);
      const direct = unique(paths.get(path), reference) || unique(foldedPaths.get(path.toLowerCase()), reference);
      if (direct) return direct;
      // A regular multi-file picker flattens directories. Only use a basename when it is unambiguous.
      const fallback = unique(basenames.get(path.split('/').pop().toLowerCase()), reference);
      if (fallback) return fallback;
      throw new ModelImportError(`缺少资源“${reference}”。请将模型、.bin、.mtl 和贴图一起上传，或上传完整文件夹。`, 'MISSING_RESOURCE', { reference, sourcePath });
    },
  };
}

/** Local URLs live only for the duration of one import. Model-provided network URLs never pass through. */
export function createResourceResolver(index, sourcePath, { trustedUrls = [], allowGeneratedBlobs = true } = {}) {
  const urls = new Map();
  const generatedBlobs = new Set();
  const trusted = new Set(trustedUrls);
  const labels = new Map();
  let disposed = false;
  return {
    resolve(url) {
      if (disposed) throw new ModelImportError('导入任务已取消。', 'CANCELLED');
      if (trusted.has(url) || /^data:/i.test(url)) return url;
      if (/^blob:/i.test(url)) {
        if (Array.from(urls.values()).includes(url)) return url;
        if (!allowGeneratedBlobs) throw new ModelImportError('请选择模型依赖的本地文件。', 'EXTERNAL_RESOURCE');
        // GLTFLoader and FBXLoader create object URLs for embedded binary images.
        generatedBlobs.add(url);
        return url;
      }
      const entry = index.resolve(url, sourcePath);
      if (!urls.has(entry)) {
        const blob = entry.file instanceof Blob ? entry.file : new Blob([entry.file]);
        const objectUrl = URL.createObjectURL(blob);
        urls.set(entry, objectUrl);
        labels.set(objectUrl, entry.path);
      }
      return urls.get(entry);
    },
    label(url) { return labels.get(url) || url; },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const url of urls.values()) URL.revokeObjectURL(url);
      for (const url of generatedBlobs) URL.revokeObjectURL(url);
      urls.clear();
      generatedBlobs.clear();
    },
  };
}
