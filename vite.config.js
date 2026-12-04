import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import vue from '@vitejs/plugin-vue';

const root = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const threeRoot = resolve(dirname(require.resolve('three')), '..');
const decoderRoot = resolve(threeRoot, 'examples/jsm/libs');
const decoders = [
  'basis/basis_transcoder.js', 'basis/basis_transcoder.wasm',
  'draco/gltf/draco_decoder.js', 'draco/gltf/draco_decoder.wasm', 'draco/gltf/draco_wasm_wrapper.js',
];
const licenses = ['three-MIT.txt', 'vue-MIT.txt', 'draco-Apache-2.0.txt', 'basis-universal-Apache-2.0.txt', 'meshoptimizer-MIT.txt'];
const files = new Map([
  ...decoders.map(name => [name, resolve(decoderRoot, name)]),
  ...licenses.map(name => ['licenses/' + name, resolve(root, 'licenses', name)]),
  ['LICENSE', resolve(root, 'LICENSE')],
  ['THIRD_PARTY_NOTICES.md', resolve(root, 'THIRD_PARTY_NOTICES.md')],
]);

function loaderAssets() {
  return {
    name: 'scene-editor-loader-assets',
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        const pathname = (request.url || '').split('?')[0];
        if (!pathname.startsWith(server.config.base)) return next();
        const path = pathname.slice(server.config.base.length);
        const file = decoders.includes(path) && files.get(path);
        if (!file) return next();
        try {
          const data = await readFile(file);
          response.setHeader('Content-Type', path.endsWith('.wasm') ? 'application/wasm' : 'application/javascript');
          response.end(data);
        } catch (error) { next(error); }
      });
    },
    async generateBundle() {
      for (const [fileName, path] of files) {
        this.emitFile({ type: 'asset', fileName, source: await readFile(path) });
      }
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, root, 'VITE_');
  return { base: env.VITE_BASE_PATH || '/', plugins: [vue(), loaderAssets()] };
});
