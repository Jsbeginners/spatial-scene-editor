import * as THREE from 'three';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export function previewModel(container, template) {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setClearColor('#263334');
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.setPixelRatio(Math.min(1.5, devicePixelRatio || 1));
  container.append(renderer.domElement);
  const scene = new THREE.Scene();
  const root = clone(template);
  scene.add(root, new THREE.HemisphereLight('#d6e9ff', '#ac9b82', 2.5));
  const light = new THREE.DirectionalLight('#ffffff', 2.6);
  light.position.set(1, 3, 2);
  scene.add(light);
  const sphere = new THREE.Box3().setFromObject(root).getBoundingSphere(new THREE.Sphere());
  const extent = Math.max(.1, sphere.radius);
  const camera = new THREE.PerspectiveCamera(42, 1, extent * .01, extent * 100);
  camera.position.copy(sphere.center).addScaledVector(new THREE.Vector3(1, .65, 1.2).normalize(), extent * 3.8);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.copy(sphere.center);
  controls.enableDamping = true;
  controls.autoRotate = true;
  controls.autoRotateSpeed = .75;
  const resize = () => {
    const { clientWidth: width, clientHeight: height } = container;
    renderer.setSize(Math.max(1, width), Math.max(1, height), false);
    camera.aspect = Math.max(1, width) / Math.max(1, height);
    camera.updateProjectionMatrix();
  };
  const observer = new ResizeObserver(resize);
  observer.observe(container);
  resize();
  renderer.setAnimationLoop(() => { controls.update(); renderer.render(scene, camera); });
  return () => {
    observer.disconnect();
    renderer.setAnimationLoop(null);
    root.traverse(object => { if (object.isSkinnedMesh) object.skeleton.dispose(); });
    controls.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    renderer.domElement.remove();
  };
}
