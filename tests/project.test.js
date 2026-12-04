import test from 'node:test';
import assert from 'node:assert/strict';
import { createHistory, createNode, createProject, descendants, normalizeProject, readCoordinate } from '../src/project.js';
import { importProject, importSettings } from '../src/storage.js';
import { terrainTriangle, toGeographic, toLocal } from '../src/terrain.js';

const jsonFile = value => new Blob([JSON.stringify(value)], { type: 'application/json' });

test('scene editing retains file references across delete, undo, redo and history eviction', () => {
  const initial = createProject(false);
  const asset = { id: 'model', name: 'Hall', type: 'model', path: 'hall.gltf', files: [
    { key: 'a', path: 'hall.gltf' }, { key: 'b', path: 'under/hall.bin' },
  ] };
  const parent = createNode('group', { id: 'group' });
  const model = createNode('model', { id: 'child', assetId: asset.id, parentId: parent.id });
  const next = normalizeProject({ ...initial, nodes: [parent, model], assets: [asset] });
  const history = createHistory(initial, 1);
  history.commit(next);
  assert.deepEqual(descendants(next.nodes, parent.id), new Set(['group', 'child']));
  history.commit(initial);
  assert.deepEqual(history.retainedFileKeys(), new Set(['a', 'b']));
  assert.equal(history.undo(), next);
  assert.equal(history.redo(), initial);
  history.commit({ ...initial, name: 'Second scene' });
  assert.equal(history.retainedFileKeys().size, 0);
  assert.equal(history.canRedo, false);
});

test('hierarchy validation rejects cycles and missing model references', () => {
  const initial = createProject(false);
  const a = createNode('group', { id: 'a', parentId: 'b' });
  const b = createNode('group', { id: 'b', parentId: 'a' });
  assert.throws(() => normalizeProject({ ...initial, nodes: [a, b] }), /层级/);
  const model = createNode('model', { id: 'm', assetId: 'missing' });
  assert.throws(() => normalizeProject({ ...initial, nodes: [model] }), /缺失/);
  assert.throws(() => readCoordinate({ longitude: 181, latitude: 0 }), /经纬度/);
});

test('single object and settings edits preserve unrelated snapshot references through undo and redo', () => {
  const initial = createProject();
  const history = createHistory(initial);
  const pavilion = initial.nodes[1];
  assert.equal(history.commitNode(pavilion.id, { position: [...pavilion.position] }), initial);
  const moved = history.commitNode(pavilion.id, { position: [1, 2, 999999], scale: [0, 1, 1] });
  assert.deepEqual(moved.nodes[1].position, [1, 2, 100000]);
  assert.deepEqual(moved.nodes[1].scale, [.0001, 1, 1]);
  assert.equal(moved.nodes[1].materials, pavilion.materials);
  assert.equal(moved.nodes[2], initial.nodes[2]);
  assert.equal(moved.assets, initial.assets);
  assert.throws(() => history.commitNode(pavilion.id, { parentId: pavilion.id }), /完整校验/);
  const configured = history.commitSettings({ geo: { radius: 90000 }, render: { grid: false } });
  assert.equal(configured.nodes, moved.nodes);
  assert.equal(configured.geo.radius, 5000);
  assert.equal(configured.render.grid, false);
  assert.equal(configured.clouds, initial.clouds);
  assert.equal(history.undo(), moved);
  assert.equal(history.undo(), initial);
  assert.equal(history.redo(), moved);
  assert.equal(history.redo(), configured);
});

test('single object edits still validate material texture references and preserve undo data', () => {
  const texture = { id: 'surface', name: 'Surface', type: 'texture', path: 'surface.png', files: [{ key: 'asset', path: 'surface.png' }] };
  const initial = normalizeProject({ ...createProject(), assets: [texture] });
  const history = createHistory(initial);
  const changed = history.commitNode('pavilion', {
    materials: { 0: { roughness: 3, textures: { map: 'surface', normalMap: 'missing' } } },
  });
  assert.deepEqual(changed.nodes[1].materials[0], { roughness: 1, textures: { map: 'surface' } });
  assert.deepEqual(history.undo().nodes[1].materials, {});
  assert.deepEqual(history.redo().nodes[1].materials, changed.nodes[1].materials);
  assert.deepEqual(history.retainedFileKeys(), new Set(['asset']));
});

test('portable scenes restore companion files and reject corrupt indexes', async () => {
  const initial = createProject(false);
  const texture = { id: 'tex', name: 'Texture', type: 'texture', path: 'materials/base.png', files: [
    { key: 't1', path: 'materials/base.png' },
  ] };
  const node = createNode('model', { id: 'm', materials: { 0: { preset: 'invalid', textures: { map: 'tex', normalMap: 'missing' } } } });
  const project = { ...initial, assets: [texture], nodes: [node] };
  const files = [{ key: 't1', type: 'image/png', base64: 'AQID' }];
  const loaded = await importProject(jsonFile({ project, files }));
  assert.deepEqual(loaded.project.nodes[0].materials[0], { textures: { map: 'tex' } });
  assert.deepEqual(new Uint8Array(await loaded.blobs.get('t1').arrayBuffer()), new Uint8Array([1, 2, 3]));
  await assert.rejects(importProject(jsonFile({ project, files: [] })), /缺少资源/);
  await assert.rejects(importProject(jsonFile({ project, files: [...files, ...files] })), /索引/);
  await assert.rejects(importProject(jsonFile({ project: { ...project, version: 99 }, files })), /版本/);
});

test('exchangeable settings normalize fields and leave objects and asset references out of the patch', async () => {
  const settings = { ...createProject(), geo: { enabled: true, longitude: 10, radius: 90000 }, clouds: { density: 99 } };
  const patch = await importSettings(jsonFile({ kind: 'spatial-scene-settings', version: 1, settings }));
  assert.deepEqual(Object.keys(patch), ['geo', 'sky', 'clouds', 'render']);
  assert.equal(patch.geo.enabled, true);
  assert.equal(patch.geo.radius, 5000);
  assert.equal(patch.clouds.density, 2);
  await assert.rejects(importSettings(jsonFile({ version: 1, settings })), /配置格式/);
});

test('local coordinates are east/up/south and round trip near the date line', () => {
  const anchor = { latitude: 31, longitude: 179.9995 };
  const destination = { latitude: 30.9994, longitude: -179.9995, height: 53.8 };
  const local = toLocal(anchor, destination, 50);
  assert.ok(local.x > 90 && local.z > 60);
  assert.ok(Math.abs(local.y - 3.8) < .02);
  const restored = toGeographic(anchor, local, 50);
  assert.ok(Math.abs(restored.longitude - destination.longitude) < 1e-9);
  assert.ok(Math.abs(restored.latitude - destination.latitude) < 1e-9);
  assert.ok(Math.abs(restored.height - destination.height) < 1e-6);
});

test('terrain height interpolation follows the displayed triangle on both sides of the cell diagonal', () => {
  assert.deepEqual(terrainTriangle(10, 1, -5, -5), { vertices: [0, 2, 1], weights: [.5, .25, .25] });
  assert.deepEqual(terrainTriangle(10, 1, 5, 5), { vertices: [2, 3, 1], weights: [.25, .5, .25] });
  assert.deepEqual(terrainTriangle(10, 1, 10, 10).weights, [0, 1, 0]);
  assert.equal(terrainTriangle(10, 1, 11, 0), null);
});
