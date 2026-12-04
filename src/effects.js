import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { Sky } from 'three/addons/objects/Sky.js';
import { createCloudNoiseTexture } from './cloudNoise.js';
import { sunDirectionEcef } from './geo/solarPosition.js';

export const QUALITY = {
  performance: { ratio: 1, msaa: 0, cloudRatio: .32, samples: 25, shadow: 1024, water: 256 },
  balanced: { ratio: 1.5, msaa: 2, cloudRatio: .48, samples: 38, shadow: 2048, water: 512 },
  detailed: { ratio: 2, msaa: 4, cloudRatio: .62, samples: 56, shadow: 4096, water: 768 },
};
const TONES = { aces: THREE.ACESFilmicToneMapping, agx: THREE.AgXToneMapping, neutral: THREE.NeutralToneMapping, none: THREE.LinearToneMapping };

const vertexShader = /* glsl */`
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;
const cloudShader = /* glsl */`
  precision highp sampler3D;
  varying vec2 vUv;
  uniform sampler2D depthMap;
  uniform sampler3D noiseVolume;
  uniform mat4 invProjection, cameraWorld;
  uniform vec3 sun, skyTint;
  uniform vec2 wind;
  uniform float cloudBase, thickness, coverage, density, daytime;
  uniform int steps;

  float field(vec3 p, float lod) {
    vec3 samplePoint = p - vec3(wind.x, 0.0, wind.y);
    vec3 q = samplePoint / vec3(1450.0, 900.0, 1450.0) + vec3(0.27, 0.13, 0.61);
    vec3 n = textureLod(noiseVolume, q, lod).rgb;
    float weather = textureLod(noiseVolume, vec3(q.xz * 0.37, 0.48), lod).b;
    float h = (p.y - cloudBase) / thickness;
    float vertical = smoothstep(0.0, 0.22, h) * (1.0 - smoothstep(0.55 + weather * 0.25, 1.0, h));
    float body = n.r * 0.74 + weather * 0.26 - (1.0 - vertical) * 0.20 - (1.0 - n.g) * 0.07;
    float threshold = mix(0.72, 0.28, coverage);
    return smoothstep(threshold, threshold + 0.16, body) * vertical * density;
  }

  void main() {
    gl_FragColor = vec4(0.0);
    vec2 ndc = vUv * 2.0 - 1.0;
    vec4 unprojected = invProjection * vec4(ndc, 1.0, 1.0);
    vec3 rd = normalize(mat3(cameraWorld) * unprojected.xyz);
    vec3 ro = cameraWorld[3].xyz;
    if (abs(rd.y) < 0.00001) return;
    vec2 interval = (vec2(cloudBase, cloudBase + thickness) - ro.y) / rd.y;
    float start = max(0.0, min(interval.x, interval.y));
    float end = min(36000.0, max(interval.x, interval.y));
    float depth = texture2D(depthMap, vUv).r;
    if (depth < 0.9999999) {
      vec4 hit = invProjection * vec4(ndc, depth * 2.0 - 1.0, 1.0);
      end = min(end, length(hit.xyz / hit.w));
    }
    if (end <= start || coverage <= 0.0 || density <= 0.0) return;
    float stepLength = (end - start) / float(steps);
    float transmittance = 1.0;
    vec3 radiance = vec3(0.0);
    float phase = 0.85 + 0.55 * pow(max(0.0, dot(sun, rd)), 5.0);
    float lod = clamp(log2(max(1.0, stepLength / 26.0)), 0.0, 4.0);
    for (int i = 0; i < 64; ++i) {
      if (i >= steps || transmittance <= 0.018) break;
      float distanceAlong = start + (float(i) + 0.5) * stepLength;
      vec3 p = ro + rd * distanceAlong;
      float amount = field(p, lod) * (1.0 - smoothstep(16000.0, 36000.0, distanceAlong));
      if (amount < 0.004) continue;
      float lightStep = max(15.0, min(thickness * 0.19, 230.0));
      float occlusion = field(p + sun * lightStep, lod + 0.35) + 0.65 * field(p + sun * lightStep * 2.8, lod + 0.65);
      float lit = exp(-occlusion * lightStep * 0.033);
      vec3 shade = mix(vec3(0.028, 0.037, 0.066), vec3(0.55, 0.64, 0.80) * mix(vec3(1.0), skyTint, 0.32), daytime);
      vec3 sunlight = mix(vec3(1.65, 0.86, 0.53), vec3(1.64, 1.58, 1.50), smoothstep(0.04, 0.38, sun.y));
      float opacity = 1.0 - exp(-amount * stepLength * 0.023);
      radiance += (shade + sunlight * lit * phase * daytime) * opacity * transmittance;
      transmittance *= 1.0 - opacity;
    }
    gl_FragColor = vec4(radiance, 1.0 - transmittance);
  }
`;
const combineShader = /* glsl */`
  varying vec2 vUv;
  uniform sampler2D sceneMap, cloudMap, depthMap;
  uniform mat4 invProjection, cameraWorld;
  uniform float cloudBase;
  void main() {
    vec3 sceneColor = texture2D(sceneMap, vUv).rgb;
    vec4 clouds = texture2D(cloudMap, vUv);
    float depth = texture2D(depthMap, vUv).r;
    if (depth < 0.9999999 && cameraWorld[3].y < cloudBase) {
      vec4 hit = invProjection * vec4(vUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
      vec3 point = (cameraWorld * vec4(hit.xyz / hit.w, 1.0)).xyz;
      if (point.y + 1.0 < cloudBase) clouds = vec4(0.0);
    }
    gl_FragColor = vec4(sceneColor * (1.0 - clouds.a) + clouds.rgb, 1.0);
  }
`;
const pass = (fragmentShader, uniforms) => new THREE.ShaderMaterial({
  vertexShader, fragmentShader, uniforms, depthTest: false, depthWrite: false, toneMapped: false,
});

function localSun({ latitude, longitude }, { hour, date }, output) {
  const utc = Date.parse(date + 'T00:00:00Z') + (hour - longitude / 15) * 3600000;
  const p = sunDirectionEcef(utc);
  const lon = THREE.MathUtils.degToRad(longitude), lat = THREE.MathUtils.degToRad(latitude);
  const meridian = p.x * Math.cos(lon) + p.y * Math.sin(lon);
  return output.set(
    -p.x * Math.sin(lon) + p.y * Math.cos(lon),
    meridian * Math.cos(lat) + p.z * Math.sin(lat),
    meridian * Math.sin(lat) - p.z * Math.cos(lat),
  ).normalize();
}

export function createEffects(renderer, scene, camera, onIssue) {
  const sky = new Sky();
  const atmosphere = sky.material.uniforms;
  const skyTint = new THREE.Color();
  atmosphere.editorSkyTint = { value: skyTint };
  atmosphere.editorDaylight = { value: 1 };
  // Match the sky's radiance to the scene-linear render target before OutputPass.
  // The same material supplies the filtered environment map.
  sky.material.fragmentShader = /* glsl */ `
    uniform vec3 editorSkyTint;
    uniform float editorDaylight;
    ${sky.material.fragmentShader.replace('gl_FragColor = vec4( texColor, 1.0 );', /* glsl */ `
      vec3 skyRadiance = min(texColor * 0.075, vec3(12.0)) * mix(vec3(1.0), editorSkyTint, 0.22);
      vec3 nightSky = mix(vec3(0.008, 0.014, 0.032), vec3(0.003, 0.006, 0.017), max(0.0, direction.y));
      gl_FragColor = vec4(mix(nightSky, skyRadiance, editorDaylight), 1.0);
    `)}
  `;
  sky.scale.setScalar(10000);
  sky.frustumCulled = false;
  sky.onBeforeRender = (_renderer, _scene, view) => {
    // Centre the backdrop on the active view, including a water capture camera.
    sky.position.setFromMatrixPosition(view.matrixWorld);
    sky.updateMatrixWorld();
  };
  atmosphere.cloudCoverage.value = 0;
  scene.add(sky);
  const sun = new THREE.DirectionalLight(0xffffff, 2);
  const ambient = new THREE.HemisphereLight('#c1dcf5', '#81745c', 1);
  const shadow = sun.shadow;
  const shadowTarget = new THREE.Vector3();
  const shadowDirection = new THREE.Vector3();
  let shadowExtent;
  shadow.normalBias = .08;
  shadow.bias = -.0003;
  shadow.radius = 2;
  sun.castShadow = true;
  scene.add(sun, sun.target, ambient);
  const fog = new THREE.FogExp2();
  scene.fog = fog;
  const pmrem = new THREE.PMREMGenerator(renderer);
  const capture = new THREE.Scene();
  const captureSky = new THREE.Mesh(sky.geometry, sky.material);
  captureSky.scale.copy(sky.scale);
  captureSky.frustumCulled = false;
  capture.add(captureSky);
  let environment, capturePending = true, captureAfter = 0, disposed = false;
  const sunVector = new THREE.Vector3();
  const tint = new THREE.Color();
  const wind = new THREE.Vector2(), drift = new THREE.Vector2();

  const depthTexture = new THREE.DepthTexture(1, 1, THREE.UnsignedIntType);
  const hdr = renderer.extensions.has('EXT_color_buffer_float') ? THREE.HalfFloatType : THREE.UnsignedByteType;
  if (hdr !== THREE.HalfFloatType) onIssue('此设备缺少浮点颜色缓冲，已使用低动态范围');
  const frame = new THREE.WebGLRenderTarget(1, 1, { type: hdr, depthTexture });
  const combined = new THREE.WebGLRenderTarget(1, 1, { type: hdr, depthBuffer: false });
  const cloudFrame = new THREE.WebGLRenderTarget(1, 1, { type: hdr, depthBuffer: false });
  const uniforms = {
    invProjection: { value: camera.projectionMatrixInverse }, cameraWorld: { value: camera.matrixWorld },
    cloudBase: { value: 215 }, depthMap: { value: depthTexture },
  };
  const cloud = pass(cloudShader, {
    ...uniforms, noiseVolume: { value: null }, sun: { value: sunVector }, skyTint: { value: tint },
    wind: { value: drift }, thickness: { value: 170 }, coverage: { value: .5 }, density: { value: 1 },
    daytime: { value: 1 }, steps: { value: 38 },
  });
  const combine = pass(combineShader, {
    ...uniforms, sceneMap: { value: frame.texture }, cloudMap: { value: cloudFrame.texture },
  });
  const quad = new FullScreenQuad(null);
  const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), .08, .45, 1.12);
  const output = new OutputPass();
  output.renderToScreen = true;
  let noiseTexture, settings, quality = QUALITY.balanced;

  function resize(w, h) {
    frame.setSize(w, h);
    combined.setSize(w, h);
    cloudFrame.setSize(Math.max(1, Math.round(w * quality.cloudRatio)), Math.max(1, Math.round(h * quality.cloudRatio)));
    bloom.setSize(w, h);
  }

  function update(project, previous) {
    const { sky: skyConfig, clouds, render, geo } = project;
    settings = render;
    quality = QUALITY[render.quality];
    const samples = hdr === THREE.HalfFloatType ? Math.min(quality.msaa, renderer.capabilities.maxSamples) : 0;
    if (frame.samples !== samples) {
      frame.dispose();
      frame.samples = samples;
    }
    if (shadow.mapSize.x !== quality.shadow) {
      shadow.map?.dispose();
      shadow.map = null;
      shadow.mapSize.set(quality.shadow, quality.shadow);
    }
    renderer.shadowMap.enabled = render.shadows;
    renderer.toneMapping = TONES[render.tone];
    renderer.toneMappingExposure = render.exposure;
    fog.density = render.fog;
    fog.color.set(render.fogColor);
    localSun(geo, skyConfig, sunVector);
    const daylight = THREE.MathUtils.smoothstep(sunVector.y, -.16, .085);
    const daylightDirect = THREE.MathUtils.smoothstep(sunVector.y, -.028, .14);
    tint.set(skyConfig.color);
    skyTint.copy(tint);
    atmosphere.editorDaylight.value = daylight;
    atmosphere.sunPosition.value.copy(sunVector).multiplyScalar(1000);
    atmosphere.turbidity.value = skyConfig.turbidity;
    atmosphere.rayleigh.value = skyConfig.rayleigh;
    atmosphere.mieCoefficient.value = skyConfig.mie;
    atmosphere.mieDirectionalG.value = .82;
    sun.color.set('#ffb478').lerp(new THREE.Color('#fff3de'), THREE.MathUtils.smoothstep(sunVector.y, .025, .52));
    sun.intensity = skyConfig.sun * daylightDirect;
    sun.castShadow = sun.intensity > .002;
    renderer.shadowMap.needsUpdate = true;
    ambient.color.copy(tint);
    ambient.intensity = skyConfig.ambient * (.15 + daylight * .85);
    scene.environmentIntensity = skyConfig.ambient * .7;
    uniforms.cloudBase.value = clouds.base;
    cloud.uniforms.thickness.value = clouds.thickness;
    cloud.uniforms.coverage.value = clouds.enabled ? clouds.coverage : 0;
    cloud.uniforms.density.value = clouds.density;
    cloud.uniforms.daytime.value = daylight;
    cloud.uniforms.steps.value = quality.samples;
    const angle = THREE.MathUtils.degToRad(clouds.direction);
    wind.set(Math.sin(angle), -Math.cos(angle)).multiplyScalar(clouds.speed);
    bloom.strength = render.bloom;
    if (!previous || JSON.stringify(skyConfig) !== JSON.stringify(previous.sky)
      || geo.longitude !== previous.geo.longitude || geo.latitude !== previous.geo.latitude
      || render.fog !== previous.render.fog || render.fogColor !== previous.render.fogColor) {
      capturePending = true;
      captureAfter = performance.now() + (environment ? 190 : 0);
    }
  }

  function render(target, delta) {
    if (capturePending && performance.now() >= captureAfter && hdr === THREE.HalfFloatType) {
      capturePending = false;
      atmosphere.showSunDisc.value = 0;
      try {
        environment = pmrem.fromScene(capture, .035, .1, 40, { size: 128, renderTarget: environment });
        scene.environment = environment.texture;
      } finally { atmosphere.showSunDisc.value = 1; }
    }
    const extent = THREE.MathUtils.clamp(camera.position.distanceTo(target) * .58, 40, 900);
    if (shadowExtent !== extent || !shadowTarget.equals(target) || !shadowDirection.equals(sunVector)) {
      shadowExtent = extent;
      shadowTarget.copy(target);
      shadowDirection.copy(sunVector);
      sun.target.position.copy(target);
      sun.position.copy(target).addScaledVector(sunVector, 700);
      Object.assign(shadow.camera, { left: -extent, right: extent, top: extent, bottom: -extent, near: 1, far: 1600 });
      shadow.camera.updateProjectionMatrix();
      renderer.shadowMap.needsUpdate = true;
    }
    drift.addScaledVector(wind, delta);
    renderer.setRenderTarget(frame);
    renderer.render(scene, camera);
    let current = frame;
    if (cloud.uniforms.coverage.value > 0 && cloud.uniforms.density.value > 0) {
      noiseTexture ??= createCloudNoiseTexture(32);
      cloud.uniforms.noiseVolume.value = noiseTexture;
      quad.material = cloud;
      renderer.setRenderTarget(cloudFrame);
      quad.render(renderer);
      quad.material = combine;
      renderer.setRenderTarget(combined);
      quad.render(renderer);
      current = combined;
    }
    if (settings.bloom > 0 && hdr === THREE.HalfFloatType) bloom.render(renderer, null, current, delta, false);
    output.render(renderer, null, current);
  }
  return { sun: sunVector, hdr: hdr === THREE.HalfFloatType, resize, update, render,
    restoreEnvironment() { capturePending = true; captureAfter = 0; },
    dispose() {
      scene.environment = null;
      scene.remove(sky, sun, sun.target, ambient);
      sky.geometry.dispose(); sky.material.dispose();
      shadow.dispose(); environment?.dispose(); pmrem.dispose();
      for (const item of [frame, combined, cloudFrame, noiseTexture, cloud, combine, quad, bloom, output]) item?.dispose();
    },
  };
}
