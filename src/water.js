import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { Refractor } from 'three/addons/objects/Refractor.js';

const vertexShader = /* glsl */`
  #include <fog_pars_vertex>
  varying vec3 worldPosition;
  varying vec3 planeX, planeY, planeNormal;
  varying vec4 screenPosition;
  void main() {
    worldPosition = (modelMatrix * vec4(position, 1.0)).xyz;
    planeX = normalize(modelMatrix[0].xyz);
    planeY = normalize(modelMatrix[1].xyz);
    planeNormal = normalize(cross(planeX, planeY));
    vec4 mvPosition = viewMatrix * vec4(worldPosition, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    screenPosition = gl_Position;
    #include <fog_vertex>
  }
`;
const fragmentShader = /* glsl */`
  #include <fog_pars_fragment>
  uniform sampler2D reflectionMap, refractionMap;
  uniform vec3 tint, sunDirection;
  uniform vec2 drift;
  uniform float time, wavelength, uRippleStrength, reflectStrength, refractStrength;
  varying vec3 worldPosition;
  varying vec3 planeX, planeY, planeNormal;
  varying vec4 screenPosition;
  void main() {
    vec2 metres = vec2(dot(worldPosition, planeX), dot(worldPosition, planeY));
    vec2 waves = (metres - drift) * (6.283185 / wavelength);
    float a = cos(dot(waves, vec2(.77, .64)) + time * .18);
    float b = cos(dot(waves, vec2(-.52, .89)) * 1.41 - time * .25);
    vec2 normalOffset = (vec2(.77, .64) * a + vec2(-.52, .89) * b * .53) * uRippleStrength * .19;
    vec3 surfaceNormal = normalize(vec3(normalOffset.x, 1., normalOffset.y));
    vec3 n = normalize(planeX * surfaceNormal.x + planeY * surfaceNormal.z + planeNormal * surfaceNormal.y);
    vec3 viewDir = normalize(cameraPosition - worldPosition);
    float fresnel = 0.028 + 0.972 * pow(1.0 - clamp(dot(n, viewDir), 0.0, 1.0), 5.0);
    vec2 uv = screenPosition.xy / screenPosition.w * 0.5 + 0.5;
    vec2 distortion = surfaceNormal.xz * (0.005 + 0.02 * uRippleStrength);
    vec2 refractUv = clamp(uv + distortion, vec2(0.002), vec2(0.998));
    vec2 reflectUv = clamp(vec2(1.0 - uv.x, uv.y) + distortion * vec2(-1.0, 1.0), vec2(0.002), vec2(0.998));
    vec3 transmitted = texture2D(refractionMap, refractUv).rgb * mix(vec3(0.37), sqrt(tint), 0.72);
    vec3 reflected = texture2D(reflectionMap, reflectUv).rgb;
    vec3 body = tint * 0.56 + mix(vec3(0.0), transmitted, refractStrength) * 0.67;
    float glint = pow(max(dot(reflect(-sunDirection, n), viewDir), 0.0), 75.0) * smoothstep(0.0, 0.14, sunDirection.y);
    gl_FragColor = vec4(mix(body, reflected, reflectStrength * fresnel) + glint * vec3(1.9, 1.64, 1.36), 1.0);
    #include <fog_fragment>
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export function createWaterSystem({ grid, sun, hdr }) {
  const surfaces = new Set();
  return {
    add() {
      const geometry = new THREE.PlaneGeometry(1, 1);
      const captureOptions = { textureWidth: 256, textureHeight: 256, multisample: 0, clipBias: .0005 };
      const reflection = new Reflector(geometry, captureOptions);
      const refraction = new Refractor(geometry, captureOptions);
      if (!hdr) for (const capture of [reflection, refraction]) capture.getRenderTarget().texture.type = THREE.UnsignedByteType;
      const uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
        reflectionMap: { value: null }, refractionMap: { value: null },
        tint: { value: new THREE.Color() }, sunDirection: { value: new THREE.Vector3() }, drift: { value: new THREE.Vector2() },
        time: { value: 0 }, wavelength: { value: 4 }, uRippleStrength: { value: .5 },
        reflectStrength: { value: 1 }, refractStrength: { value: 1 },
      }]);
      uniforms.reflectionMap.value = reflection.getRenderTarget().texture;
      uniforms.refractionMap.value = refraction.getRenderTarget().texture;
      uniforms.sunDirection.value = sun;
      const material = new THREE.ShaderMaterial({ uniforms, vertexShader, fragmentShader, fog: true });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.rotation.x = -Math.PI / 2;
      const direction = new THREE.Vector2();
      let reflect = true, refract = true, speed = 0;
      surfaces.add(mesh);
      mesh.onBeforeRender = (renderer, scene, camera, _geometry, renderedMaterial, group) => {
        if (camera.isVirtualCamera || (!reflect && !refract)) return;
        const hidden = [...surfaces].filter(surface => surface.visible);
        const gridVisible = grid.visible;
        for (const surface of hidden) surface.visible = false;
        grid.visible = false;
        try {
          for (const capture of [reflect && reflection, refract && refraction]) {
            if (!capture) continue;
            capture.matrixWorld.copy(mesh.matrixWorld);
            capture.onBeforeRender(renderer, scene, camera, geometry, renderedMaterial, group);
          }
        } finally {
          grid.visible = gridVisible;
          for (const surface of hidden) surface.visible = true;
        }
      };
      return {
        mesh,
        update(config, quality) {
          const { width, length, color, waves, wavelength, direction: heading } = config;
          mesh.scale.set(width, length, 1);
          uniforms.tint.value.set(color);
          uniforms.wavelength.value = wavelength;
          uniforms.uRippleStrength.value = waves;
          uniforms.reflectStrength.value = config.reflection;
          uniforms.refractStrength.value = config.refraction;
          reflect = config.reflection > 0; refract = config.refraction > 0;
          const angle = THREE.MathUtils.degToRad(heading);
          direction.set(Math.sin(angle), Math.cos(angle));
          speed = config.speed;
          reflection.getRenderTarget().setSize(quality.water, quality.water);
          refraction.getRenderTarget().setSize(quality.water, quality.water);
        },
        tick(delta) {
          uniforms.time.value += delta;
          uniforms.drift.value.addScaledVector(direction, speed * delta);
        },
        dispose() {
          surfaces.delete(mesh);
          mesh.removeFromParent();
          reflection.dispose(); refraction.dispose(); geometry.dispose(); material.dispose();
        },
      };
    },
  };
}
