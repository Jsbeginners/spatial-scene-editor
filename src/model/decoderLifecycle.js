import { ModelImportError } from './localFiles.js';

export const DEFAULT_IMPORT_TIMEOUT_MS = 120_000;

/** All browser loader stages must settle even if a Worker dies without replying. */
export function createImportLifecycle({ timeoutMs = DEFAULT_IMPORT_TIMEOUT_MS, name = '模型' } = {}) {
  const duration = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_IMPORT_TIMEOUT_MS;
  let fail;
  const failure = new Promise((_resolve, reject) => { fail = reject; });
  // Decoder errors may arrive just before the caller reaches its next asynchronous stage.
  failure.catch(() => {});
  const timer = setTimeout(() => fail(new ModelImportError(
    `${name} 导入超过 ${Math.max(1, Math.ceil(duration / 1000))} 秒，已停止等待。请刷新后单独导入此模型；若仍失败，请检查模型或解码器资源。`,
    'IMPORT_TIMEOUT', { timeoutMs: duration },
  )), duration);
  return {
    wait(promise) { return Promise.race([promise, failure]); },
    fail,
    cancel() { fail(new ModelImportError('导入任务已取消。', 'CANCELLED')); },
    dispose() { clearTimeout(timer); },
  };
}

function decoderError(name, error) {
  if (error instanceof ModelImportError) return error;
  const detail = error?.message || error?.error || '解码线程未能读取模型数据';
  return new ModelImportError(`${name} 解码失败：${detail}。请刷新后重试；若仍失败，请检查解码器资源或重新导出模型。`, 'DECODER_FAILED', { cause: error, decoder: name });
}

function workerGuard(name, onFailure) {
  const workers = new Set();
  const listeners = new Map();
  let stopped = false;
  let firstFailure = null;
  let rejectFailure;
  const failure = new Promise((_resolve, reject) => { rejectFailure = reject; });
  failure.catch(() => {});
  function reject(error) {
    if (firstFailure) return firstFailure;
    const failureError = decoderError(name, error);
    firstFailure = failureError;
    rejectFailure(failureError);
    onFailure(failureError);
    for (const worker of workers) {
      // DRACOLoader has reject callbacks; Three's KTX2 WorkerPool only has resolves.
      for (const callback of Object.values(worker._callbacks || {})) callback.reject(failureError);
    }
    return failureError;
  }
  return {
    check() { if (stopped) throw new ModelImportError('导入任务已取消。', 'CANCELLED'); },
    watch(worker) {
      this.check();
      if (!workers.has(worker)) {
        const handle = (event) => { event.preventDefault?.(); reject(event); };
        worker.addEventListener('error', handle);
        worker.addEventListener('messageerror', handle);
        workers.add(worker); listeners.set(worker, handle);
      }
      return worker;
    },
    wait(promise) { return Promise.race([promise, failure]); },
    reject,
    dispose() {
      if (stopped) return;
      stopped = true;
      const cancelled = new ModelImportError('导入任务已取消。', 'CANCELLED');
      rejectFailure(cancelled);
      for (const worker of workers) {
        for (const callback of Object.values(worker._callbacks || {})) callback.reject(cancelled);
        if (worker._callbacks) worker.onmessage = null;
        worker.removeEventListener('error', listeners.get(worker));
        worker.removeEventListener('messageerror', listeners.get(worker));
      }
      workers.clear(); listeners.clear();
    },
  };
}

export function guardDracoDecoder(decoder, { onFailure, onProgress = () => {}, total = 0 }) {
  const guard = workerGuard('DRACO', onFailure);
  const loadLibrary = decoder._loadLibrary.bind(decoder);
  decoder._loadLibrary = (url, type) => loadLibrary(url, type).then((data) => {
    const wrongScript = type === 'text' && /^\s*(?:<!doctype\b|<html\b)/i.test(data);
    const wrongWasm = type === 'arraybuffer' && !(data.byteLength >= 4 && new DataView(data).getUint32(0, true) === 0x6d736100);
    if (wrongScript || wrongWasm) {
      throw decoderError('DRACO', new Error(`解码器资源地址返回了网页或无效文件（${url}）`));
    }
    return data;
  });
  const initialize = decoder._initDecoder.bind(decoder);
  decoder._initDecoder = () => {
    const pending = guard.wait(initialize()).then(() => {
      try { guard.check(); }
      catch (error) { decoder.dispose(); throw error; }
    });
    // GLTFLoader calls DRACOLoader.preload(), which intentionally ignores this return value.
    pending.catch(() => {});
    return pending;
  };
  // The original initializer may finish fetching its JS/WASM after cancellation.
  // Free its late-created object URL even when the guarded initializer already rejected.
  const getWorker = decoder._getWorker.bind(decoder);
  decoder._getWorker = (...args) => getWorker(...args).then((worker) => guard.watch(worker)).catch((error) => { throw guard.reject(error); });
  const decode = decoder.decodeGeometry.bind(decoder);
  let decoded = 0;
  decoder.decodeGeometry = (...args) => guard.wait(decode(...args).then((geometry) => {
    try { guard.check(); }
    catch (error) { geometry.dispose(); throw error; }
    return geometry;
  })).then((geometry) => {
    decoded += 1;
    onProgress({ decoded, total });
    return geometry;
  }, (error) => { throw guard.reject(error); });
  return guard;
}

export function guardKtx2Decoder(decoder, { onFailure }) {
  const guard = workerGuard('KTX2', onFailure);
  const setWorkerCreator = decoder.workerPool.setWorkerCreator.bind(decoder.workerPool);
  decoder.workerPool.setWorkerCreator = (creator) => setWorkerCreator(() => {
    guard.check();
    return guard.watch(creator());
  });
  const postMessage = decoder.workerPool.postMessage.bind(decoder.workerPool);
  decoder.workerPool.postMessage = (...args) => guard.wait(postMessage(...args));
  return guard;
}
