import { createProject, normalizeProject, VERSION } from './project.js';

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('spatial-scene-editor', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('projects');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

async function transaction(mode, callback) {
  const database = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = database.transaction('projects', mode);
      const request = callback(tx.objectStore('projects'));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error || new Error('本地存储事务已中止'));
      tx.onerror = () => reject(tx.error);
    });
  } finally { database.close(); }
}

function requiredFiles(project, blobs) {
  const required = new Map();
  for (const asset of project.assets) {
    for (const { key, path } of asset.files) {
      const file = blobs.get(key);
      if (!(file instanceof Blob) || !file.size) throw new Error(`缺少资源文件 ${path}`);
      required.set(key, file);
    }
  }
  return required;
}

export function saveLocal(project, blobs) {
  return transaction('readwrite', store => store.put({ project, blobs: requiredFiles(project, blobs) }, 'current'));
}

export async function loadLocal() {
  const saved = await transaction('readonly', store => store.get('current'));
  if (!saved) return null;
  const project = normalizeProject(saved.project);
  return { project, blobs: requiredFiles(project, saved.blobs) };
}

function encode(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(',') + 1));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export async function exportProject(project, blobs) {
  const files = [];
  for (const [key, blob] of requiredFiles(project, blobs)) {
    files.push({ key, type: blob.type, base64: await encode(blob) });
  }
  downloadJson({ project, files }, project.name, 'spatial');
}

function downloadJson(value, name, suffix) {
  const blob = new Blob([JSON.stringify(value)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  const safeName = name.split('').map(character => '\\/:*?"<>|'.includes(character) ? '-' : character).join('');
  link.download = `${safeName}.${suffix}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

const sections = ['geo', 'sky', 'clouds', 'render'];

export function exportSettings(project) {
  const settings = Object.fromEntries(sections.map(key => [key, project[key]]));
  downloadJson({ kind: 'spatial-scene-settings', version: VERSION, settings }, project.name, 'settings');
}

export async function importSettings(file) {
  const value = JSON.parse(await file.text());
  if (value?.kind !== 'spatial-scene-settings' || value.version !== VERSION
    || sections.some(key => !value.settings?.[key] || typeof value.settings[key] !== 'object' || Array.isArray(value.settings[key]))) {
    throw new Error('场景配置格式或版本不受支持');
  }
  const selected = Object.fromEntries(sections.map(key => [key, value.settings[key]]));
  const normalized = normalizeProject({ ...createProject(false), ...selected });
  return Object.fromEntries(sections.map(key => [key, normalized[key]]));
}

function decodeBlob(base64, type) {
  const chunks = [];
  for (let i = 0; i < base64.length; i += 65536) {
    const bytes = atob(base64.slice(i, i + 65536));
    chunks.push(Uint8Array.from(bytes, c => c.charCodeAt(0)));
  }
  return new Blob(chunks, { type });
}

export async function importProject(file) {
  const payload = JSON.parse(await file.text());
  const project = normalizeProject(payload.project);
  if (!Array.isArray(payload.files)) throw new Error('场景包缺少资源列表');
  const blobs = new Map();
  const ids = new Set(project.assets.flatMap(asset => asset.files.map(entry => entry.key)));
  for (const item of payload.files) {
    if (!ids.has(item?.key) || blobs.has(item.key) || typeof item.base64 !== 'string') throw new Error('场景包资源索引损坏');
    blobs.set(item.key, decodeBlob(item.base64, typeof item.type === 'string' ? item.type : ''));
  }
  return { project, blobs: requiredFiles(project, blobs) };
}
