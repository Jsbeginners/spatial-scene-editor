import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { applyMaterialProfile } from './model/materials.js';
import { createAssetLibrary } from './assets.js';
import { createEffects, QUALITY } from './effects.js';
import { createWaterSystem } from './water.js';
import { geoKey, loadTerrain, toGeographic, toLocal } from './terrain.js';

const vector = values => new THREE.Vector3().fromArray(values);
const round = value => Number(value.toFixed(5));
const xyz = values => values.map(round);
const UP = new THREE.Vector3(0, 1, 0);
const transformFields = ['position', 'rotation', 'scale', 'geo', 'fit', 'slope', 'offset'];

function createOrigin() {
  const geometry = new THREE.PlaneGeometry(2500, 2500).rotateX(-Math.PI / 2);
  const material = new THREE.MeshStandardMaterial({ color: '#6d7c63', roughness: .94 });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = '本地地面';
  mesh.receiveShadow = true;
  const grid = new THREE.GridHelper(180, 36, '#c4d0b4', '#8d9b84');
  grid.position.y = .026;
  grid.material.transparent = true;
  grid.material.opacity = .26;
  grid.material.depthWrite = false;
  return { mesh, grid, dispose() {
    for (const object of [mesh, grid]) { object.geometry.dispose(); object.material.dispose(); }
  } };
}

function patchFor(object) {
  return {
    position: xyz(object.position.toArray()),
    rotation: xyz([object.rotation.x, object.rotation.y, object.rotation.z].map(THREE.MathUtils.radToDeg)),
    scale: xyz(object.scale.toArray()),
  };
}

export function mountViewport(container, callbacks) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
  renderer.setClearColor('#9fb5bc');
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.info.autoReset = false;
  renderer.debug.onShaderError = (gl, program, vertex, fragment) => {
    const details = [gl.getProgramInfoLog(program), gl.getShaderInfoLog(vertex), gl.getShaderInfoLog(fragment)].filter(Boolean).join(' · ');
    callbacks.issue(`Shader 编译失败 · ${details}`);
  };
  container.appendChild(renderer.domElement);
  const canvas = renderer.domElement;
  canvas.setAttribute('aria-label', '三维场景视口');
  const scene = new THREE.Scene();
  const overlay = new THREE.Scene();
  const world = new THREE.Group();
  scene.add(world);
  const camera = new THREE.PerspectiveCamera(47, 1, .15, 50000);
  const orbit = new OrbitControls(camera, canvas);
  orbit.enableDamping = true;
  orbit.minDistance = .35;
  orbit.maxDistance = 15000;
  orbit.maxPolarAngle = Math.PI * .98;
  const transform = new TransformControls(camera, canvas);
  transform.setSize(.83);
  const gizmo = transform.getHelper();
  overlay.add(gizmo);
  const ground = createOrigin();
  scene.add(ground.mesh, ground.grid);
  const effects = createEffects(renderer, scene, camera, callbacks.issue);
  const water = createWaterSystem({ grid: ground.grid, sun: effects.sun, hdr: effects.hdr, onIssue: callbacks.issue });
  const waterSurfaces = new Set();
  const library = createAssetLibrary(renderer, callbacks.blob, callbacks.asset, callbacks.assetProgress);
  const instances = new Map();
  let project, selected, terrain, terrainController, terrainRequest = '', terrainReadyKey = '';
  let disposed = false, contextLost = false, renderFailed = false, paused = false;
  let dragStart, pointerDown, width = 1, height = 1, last = performance.now(), statsTime = last, frameCount = 0;
  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(container);

  function resize() {
    if (!project || disposed) return;
    width = Math.max(1, container.clientWidth);
    height = Math.max(1, container.clientHeight);
    const quality = QUALITY[project.render.quality];
    const pixels = Math.min(window.devicePixelRatio || 1, quality.ratio);
    renderer.setPixelRatio(pixels);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    effects.resize(size.x, size.y);
  }

  function remove(instance) {
    instance.ticket++;
    for (const material of instance.edited.values()) material.dispose();
    instance.model?.dispose();
    waterSurfaces.delete(instance.water);
    instance.water?.dispose();
    for (const child of [...instance.object.children]) child.removeFromParent();
    instance.object.removeFromParent();
  }

  function setSelection(id, mode = transform.mode, space = transform.space) {
    selected = id;
    transform.setMode(mode);
    transform.setSpace(space);
    const instance = instances.get(selected);
    if (instance && visible(instance.object)) {
      if (transform.object !== instance.object) transform.attach(instance.object);
    } else transform.detach();
  }
  function visible(object) {
    for (let node = object; node; node = node.parent) if (!node.visible) return false;
    return true;
  }

  function getSurface(x, z) {
    return terrain ? terrain.surfaceAt(x, z) : project?.geo.enabled ? null : { height: 0, normal: UP };
  }

  function applyTransform(instance) {
    const { node, object } = instance;
    const parent = object.parent;
    object.position.fromArray(node.position);
    object.rotation.set(...node.rotation.map(THREE.MathUtils.degToRad));
    object.scale.fromArray(node.scale);
    if (node.geo) {
      const position = toLocal(project.geo, node.geo, terrain?.anchorHeight || 0);
      object.position.copy(parent.worldToLocal(position));
    }
    object.updateWorldMatrix(false, false);
    if (node.type !== 'model' || !node.fit || !instance.bounds) return;
    const center = object.getWorldPosition(new THREE.Vector3());
    const surface = getSurface(center.x, center.z);
    if (!surface) return;
    if (node.slope) {
      const parentRotation = parent.getWorldQuaternion(new THREE.Quaternion());
      const localUp = UP.clone().applyQuaternion(parentRotation.clone().invert());
      const localNormal = surface.normal.clone().applyQuaternion(parentRotation.clone().invert());
      object.quaternion.premultiply(new THREE.Quaternion().setFromUnitVectors(localUp, localNormal));
      object.updateWorldMatrix(false, false);
    }
    const { min, max } = instance.bounds;
    let delta = -Infinity;
    for (const x of [min.x, (min.x + max.x) * .5, max.x]) {
      for (const z of [min.z, (min.z + max.z) * .5, max.z]) {
        const point = object.localToWorld(new THREE.Vector3(x, min.y, z));
        const height = getSurface(point.x, point.z)?.height;
        if (height != null) delta = Math.max(delta, height - point.y);
      }
    }
    if (Number.isFinite(delta)) {
      center.y += delta + node.offset;
      object.position.copy(parent.worldToLocal(center));
      object.updateWorldMatrix(false, false);
    }
  }

  function updateMaterials(instance) {
    if (!instance.model) return;
    const { node, model } = instance;
    const worldPosition = node.match && terrain && instance.object.getWorldPosition(new THREE.Vector3());
    const sampled = worldPosition ? terrain.colorAt(worldPosition.x, worldPosition.z) : null;
    const signature = JSON.stringify([node.profile, node.materials, sampled?.getHex(), project.geo.balance]);
    if (instance.materialSignature === signature) return;
    instance.materialSignature = signature;
    const materialRevision = ++instance.materialRevision;
    const { entries } = model;
    const modelPath = node.assetId ? callbacks.asset(node.assetId)?.path : null;
    const usesGltfUVs = /\.gl(?:b|tf)$/i.test(modelPath || '');
    const overrides = new Map(entries.flatMap((entry, index) => {
      const preset = node.materials[index]?.preset;
      return preset ? [[entry.id, { preset }]] : [];
    }));
    applyMaterialProfile(entries, node.profile, overrides);
    for (const material of instance.edited.values()) material.dispose();
    instance.edited.clear();
    entries.forEach((entry, index) => {
      const config = node.materials[index];
      if (!config && !sampled) return;
      const source = entry.material;
      const edited = source.isMeshStandardMaterial ? source.clone() : new THREE.MeshPhysicalMaterial({
        color: source.color || 0xffffff, map: source.map, side: source.side,
        transparent: source.transparent, opacity: source.opacity, alphaTest: source.alphaTest,
      });
      if (source.isMeshStandardMaterial) {
        edited.onBeforeCompile = source.onBeforeCompile;
        edited.customProgramCacheKey = source.customProgramCacheKey;
      }
      for (const key of ['roughness', 'metalness', 'emissiveIntensity']) if (config?.[key] != null) edited[key] = config[key];
      if (config?.color) edited.color.set(config.color);
      if (sampled && edited.color) {
        const normalized = sampled.clone().multiplyScalar(1 / Math.max(.05, Math.max(sampled.r, sampled.g, sampled.b)));
        edited.color.multiply(new THREE.Color(1, 1, 1).lerp(normalized, project.geo.balance * .48));
      }
      instance.edited.set(index, edited);
      if (Array.isArray(entry.mesh.material)) entry.mesh.material[entry.materialIndex] = edited;
      else entry.mesh.material = edited;
      for (const [slot, assetId] of Object.entries(config?.textures || {})) {
        const space = ['map', 'emissiveMap'].includes(slot) ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        const flipY = source[slot]?.flipY ?? source.map?.flipY ?? !usesGltfUVs;
        library.texture(assetId, space, flipY).then(texture => {
          if (disposed || instances.get(node.id) !== instance || instance.materialRevision !== materialRevision) return;
          edited[slot] = texture;
          if (slot === 'roughnessMap' && config.roughness == null) edited.roughness = 1;
          if (slot === 'metalnessMap' && config.metalness == null) edited.metalness = 1;
          if (slot === 'emissiveMap' && edited.emissive.getHex() === 0) edited.emissive.set(0xffffff);
          edited.needsUpdate = true;
          renderer.shadowMap.needsUpdate = true;
          callbacks.changed();
        }).catch(error => callbacks.issue(error.message));
      }
    });
    callbacks.changed();
  }

  function loadModel(instance) {
    const { node } = instance;
    const latest = ++instance.ticket;
    library.instantiate(node.assetId, node.primitive).then(model => {
      if (disposed || instance.ticket !== latest) { model.dispose(); return; }
      instance.model = model;
      instance.bounds = new THREE.Box3().setFromObject(model.root);
      instance.object.add(model.root);
      refreshBranch(instance.object);
      renderer.shadowMap.needsUpdate = true;
      callbacks.changed();
    }).catch(error => {
      if (disposed || instance.ticket !== latest) return;
      instance.error = error.message;
      callbacks.issue(`${node.name} · ${error.message}`);
      callbacks.changed();
    });
  }

  function refreshBranch(root) {
    root.updateWorldMatrix(true, false);
    const pending = [root];
    while (pending.length) {
      const object = pending.pop();
      const instance = instances.get(object.userData.editorId);
      if (instance?.object === object && !(transform.dragging && transform.object === object)) {
        applyTransform(instance);
        updateMaterials(instance);
      }
      // Imported mesh hierarchies belong to their editor object and are updated by the renderer.
      for (const child of object.children) {
        if (instances.get(child.userData.editorId)?.object === child) pending.push(child);
      }
    }
  }

  function refreshTransforms() {
    refreshBranch(world);
    renderer.shadowMap.needsUpdate = true;
    setSelection(selected);
  }

  function syncChangedNodes(previous) {
    if (project.nodes === previous.nodes) return true;
    if (project.nodes.length !== previous.nodes.length) return false;
    const changes = [];
    for (let index = 0; index < project.nodes.length; index++) {
      const node = project.nodes[index], old = previous.nodes[index];
      if (node === old) continue;
      if (node.id !== old.id || node.parentId !== old.parentId || node.type !== old.type
        || node.assetId !== old.assetId || node.primitive !== old.primitive) return false;
      changes.push([node, old]);
    }
    if (changes.length > 64 && changes.length * 4 > project.nodes.length) return false;
    for (const [node, old] of changes) {
      const instance = instances.get(node.id);
      instance.node = node;
      instance.object.visible = node.visible;
      instance.object.name = node.name;
      if (node.water !== old.water) instance.water?.update(node.water, QUALITY[project.render.quality]);
    }
    for (const [node, old] of changes) {
      const instance = instances.get(node.id);
      const moved = transformFields.some(key => node[key] !== old[key]);
      const materialChanged = node.profile !== old.profile || node.materials !== old.materials || node.match !== old.match;
      if (moved) refreshBranch(instance.object);
      else if (materialChanged) updateMaterials(instance);
      if (moved || materialChanged || node.visible !== old.visible) renderer.shadowMap.needsUpdate = true;
    }
    return true;
  }

  function syncNodes() {
    const byId = new Map(project.nodes.map(node => [node.id, node]));
    for (const [id, instance] of instances) {
      const next = byId.get(id);
      if (!next || next.type !== instance.node.type || next.assetId !== instance.node.assetId || next.primitive !== instance.node.primitive) {
        remove(instance);
        instances.delete(id);
      }
    }
    for (const node of project.nodes) {
      if (!instances.has(node.id)) {
        const object = new THREE.Group();
        object.userData.editorId = node.id;
        const instance = { node, object, ticket: 0, materialRevision: 0, edited: new Map() };
        instances.set(node.id, instance);
        if (node.type === 'model') loadModel(instance);
        if (node.type === 'water') {
          instance.water = water.add();
          waterSurfaces.add(instance.water);
          object.add(instance.water.mesh);
        }
      }
      const instance = instances.get(node.id);
      instance.node = node;
      instance.object.visible = node.visible;
      instance.object.name = node.name;
      instance.water?.update(node.water, QUALITY[project.render.quality]);
    }
    for (const { node, object } of instances.values()) {
      const parent = instances.get(node.parentId)?.object || world;
      if (object.parent !== parent) {
        // Detach before applying a new hierarchy to avoid transient cycles when undoing.
        object.removeFromParent();
      }
    }
    for (const { node, object } of instances.values()) {
      if (!object.parent) (instances.get(node.parentId)?.object || world).add(object);
    }
    refreshTransforms();
  }

  function syncTerrain(force = false) {
    const key = project.geo.enabled ? geoKey(project.geo) : '';
    if (!force && key === terrainRequest) {
      terrain?.setExaggeration(project.geo.exaggeration);
      return;
    }
    terrainRequest = key;
    terrainController?.abort();
    terrain?.dispose();
    terrain = null;
    terrainReadyKey = '';
    ground.mesh.visible = true;
    if (force) refreshTransforms();
    if (!key) { callbacks.terrain({ state: 'local' }); return; }
    const controller = new AbortController();
    terrainController = controller;
    callbacks.terrain({ state: 'loading', progress: 0 });
    loadTerrain(project.geo, renderer, controller.signal, progress => {
      if (!controller.signal.aborted) callbacks.terrain({ state: 'loading', progress });
    }).then(result => {
      if (disposed || controller.signal.aborted) { result.dispose(); return; }
      terrain = result;
      terrainReadyKey = key;
      result.setExaggeration(project.geo.exaggeration);
      scene.add(result.mesh);
      ground.mesh.visible = false;
      refreshTransforms();
      callbacks.terrain({ state: 'ready', height: result.anchorHeight, missing: result.missing, gaps: result.gaps, zoom: result.zoom });
    }).catch(error => {
      if (disposed || controller.signal.aborted) return;
      callbacks.terrain({ state: 'error', message: error.message });
      callbacks.issue(error.message);
    });
  }

  function frameObject(id) {
    const instance = instances.get(id);
    const bounds = instance && new THREE.Box3().setFromObject(instance.object);
    if (!bounds || bounds.isEmpty()) return;
    const sphere = bounds.getBoundingSphere(new THREE.Sphere());
    const view = camera.position.clone().sub(orbit.target).normalize();
    orbit.target.copy(sphere.center);
    const angle = THREE.MathUtils.degToRad(camera.fov * .5);
    const fitAngle = Math.min(angle, Math.atan(Math.tan(angle) * camera.aspect));
    camera.position.copy(sphere.center).addScaledVector(view, Math.max(1, sphere.radius / Math.sin(fitAngle) * 1.22));
    orbit.update();
  }
  function setCamera(value) {
    camera.position.fromArray(value.position);
    orbit.target.fromArray(value.target);
    orbit.update();
  }
  function presetView(view) {
    const size = Math.max(20, camera.position.distanceTo(orbit.target));
    const direction = {
      top: [0, 1, .00001], north: [0, .28, -1], east: [1, .28, 0], perspective: [.58, .35, .62],
    }[view];
    if (direction) {
      camera.position.copy(orbit.target).addScaledVector(vector(direction).normalize(), size);
      orbit.update();
    }
  }

  function startDrag(event) {
    orbit.enabled = !event.value;
    if (event.value && transform.object) {
      dragStart = { id: selected, position: transform.object.getWorldPosition(new THREE.Vector3()), mode: transform.mode };
      return;
    }
    const start = dragStart;
    dragStart = null;
    if (!start) return;
    const instance = instances.get(start.id);
    if (!instance || instance.object !== transform.object) return;
    const node = instance.node;
    const patch = patchFor(instance.object);
    if (start.mode === 'translate') {
      callbacks.transform(start.id, { position: patch.position, geo: null,
        offset: round(node.offset + (instance.object.getWorldPosition(new THREE.Vector3()).y - start.position.y)) });
    } else if (start.mode === 'rotate') callbacks.transform(start.id, { rotation: patch.rotation, slope: false });
    else callbacks.transform(start.id, { scale: patch.scale.map(value => Math.max(.0001, value)) });
    refreshBranch(instance.object);
    renderer.shadowMap.needsUpdate = true;
  }
  transform.addEventListener('dragging-changed', startDrag);

  const raycaster = new THREE.Raycaster();
  const worldBounds = new THREE.Box3();
  function pointerStart(event) {
    if (event.button === 0) pointerDown = { x: event.clientX, y: event.clientY, gizmo: !!transform.axis };
  }
  function pointerEnd(event) {
    const down = pointerDown;
    pointerDown = null;
    if (!down || down.gizmo || transform.dragging || event.button !== 0
      || Math.hypot(event.clientX - down.x, event.clientY - down.y) > 5) return;
    const rect = canvas.getBoundingClientRect();
    raycaster.setFromCamera(new THREE.Vector2((event.clientX - rect.left) / rect.width * 2 - 1, 1 - (event.clientY - rect.top) / rect.height * 2), camera);
    let nearest = Infinity, id = null;
    for (const { node, object, bounds, model, water: surface } of instances.values()) {
      if ((!model && !surface) || !visible(object)) continue;
      if (bounds && !raycaster.ray.intersectsBox(worldBounds.copy(bounds).applyMatrix4(object.matrixWorld))) continue;
      const target = model?.root || surface.mesh;
      target.updateWorldMatrix(false, true);
      const hit = raycaster.intersectObject(target, true).find(item => visible(item.object));
      if (hit && hit.distance < nearest) { nearest = hit.distance; id = node.id; }
    }
    callbacks.select(id);
    const groundHit = raycaster.intersectObject(terrain?.mesh || ground.mesh, false)[0];
    if (groundHit && (!project.geo.enabled || terrain)) {
      const value = toGeographic(project.geo, groundHit.point, terrain?.anchorHeight || 0);
      callbacks.coordinate(value);
    }
  }

  function onLost(event) {
    event.preventDefault();
    contextLost = true;
    callbacks.issue('WebGL 上下文已丢失，正在等待浏览器恢复');
  }
  function onRestored() {
    contextLost = false;
    renderFailed = false;
    renderer.shadowMap.needsUpdate = true;
    effects.restoreEnvironment();
    callbacks.issue('WebGL 上下文已恢复');
  }
  canvas.addEventListener('pointerdown', pointerStart);
  canvas.addEventListener('pointerup', pointerEnd);
  canvas.addEventListener('webglcontextlost', onLost);
  canvas.addEventListener('webglcontextrestored', onRestored);

  function animate(now) {
    const delta = Math.max(0, Math.min(.05, (now - last) / 1000));
    last = now;
    if (!project || disposed || contextLost || renderFailed || paused) return;
    try {
      renderer.info.reset();
      orbit.update(delta);
      if (transform.dragging) renderer.shadowMap.needsUpdate = true;
      for (const surface of waterSurfaces) surface.tick(delta);
      effects.render(orbit.target, delta);
      renderer.autoClear = false;
      renderer.clearDepth();
      if (gizmo.visible) renderer.render(overlay, camera);
      renderer.autoClear = true;
      frameCount++;
      if (now - statsTime > 550) {
        const { calls, triangles } = renderer.info.render;
        callbacks.stats({ fps: Math.round(frameCount * 1000 / (now - statsTime)), calls, triangles,
          width: canvas.width, height: canvas.height, textures: renderer.info.memory.textures, hdr: effects.hdr });
        frameCount = 0;
        statsTime = now;
      }
    } catch (error) {
      renderer.autoClear = true;
      renderFailed = true;
      callbacks.issue(`渲染失败 · ${error.message}`);
    }
  }
  renderer.setAnimationLoop(animate);

  return {
    library,
    sync(next) {
      const previous = project;
      project = next;
      if (!previous) setCamera(next.camera);
      const geoChanged = !previous || previous.geo !== next.geo;
      if (geoChanged || previous.sky !== next.sky || previous.clouds !== next.clouds || previous.render !== next.render) {
        effects.update(next, previous);
        ground.grid.visible = next.render.grid;
      }
      const qualityChanged = !previous || previous.render.quality !== next.render.quality;
      if (qualityChanged) resize();
      if (geoChanged) syncTerrain();
      if (!previous || !syncChangedNodes(previous)) syncNodes();
      else {
        if (geoChanged) refreshTransforms();
        if (qualityChanged) for (const { node, water: surface } of instances.values()) surface?.update(node.water, QUALITY[next.render.quality]);
      }
      setSelection(selected);
    },
    setSelection, frameObject, presetView, setCamera,
    retryTerrain() { syncTerrain(true); },
    retryRender() { renderFailed = false; },
    setPaused(value) { paused = value; },
    getCamera() { return { position: xyz(camera.position.toArray()), target: xyz(orbit.target.toArray()) }; },
    pose(id) {
      const object = instances.get(id)?.object;
      return object ? patchFor(object) : null;
    },
    worldHeightDelta(id, localYDelta) {
      const object = instances.get(id)?.object;
      if (!object?.parent) return localYDelta;
      const point = object.position.clone();
      const worldY = object.parent.localToWorld(point.clone()).y;
      point.y += localYDelta;
      return object.parent.localToWorld(point).y - worldY;
    },
    getLocation(id) {
      const instance = instances.get(id);
      if (!instance) return null;
      return toGeographic(project.geo, instance.object.getWorldPosition(new THREE.Vector3()), terrain?.anchorHeight || 0);
    },
    elevationAt(lon, lat) { return terrainReadyKey ? terrain.elevationAt(lon, lat) : null; },
    materialSlots(id) {
      const item = instances.get(id);
      return item?.model?.entries.map((entry, index) => {
        const material = item.edited.get(index) || entry.material;
        return { name: entry.name, autoType: entry.autoType, color: '#' + (material.color?.getHexString() || 'ffffff'),
          roughness: material.roughness ?? .7, metalness: material.metalness ?? 0, emissiveIntensity: material.emissiveIntensity ?? 0 };
      }) || [];
    },
    reparent(id, parentId) {
      const source = instances.get(id)?.object, parent = instances.get(parentId)?.object || world;
      if (!source) return {};
      parent.updateWorldMatrix(true, false);
      source.updateWorldMatrix(true, false);
      const local = parent.matrixWorld.clone().invert().multiply(source.matrixWorld);
      const result = new THREE.Object3D();
      local.decompose(result.position, result.quaternion, result.scale);
      return patchFor(result);
    },
    dispose() {
      disposed = true;
      terrainController?.abort();
      terrain?.dispose();
      renderer.setAnimationLoop(null);
      resizeObserver.disconnect();
      transform.removeEventListener('dragging-changed', startDrag);
      transform.dispose();
      orbit.dispose();
      canvas.removeEventListener('pointerdown', pointerStart);
      canvas.removeEventListener('pointerup', pointerEnd);
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
      for (const instance of instances.values()) remove(instance);
      library.dispose();
      effects.dispose();
      ground.dispose();
      renderer.dispose();
      canvas.remove();
    },
  };
}
