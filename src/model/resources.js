/** Release shared Three resources once, including imported image bitmaps. */
export function disposeObject(root) {
  const tracker = createResourceTracker();
  tracker.track(root);
  tracker.fail();
}

export function createResourceTracker() {
  const resources = new Set();
  const closedImages = new Set();
  const disposedResources = new Set();
  const retainedResources = new Set();
  const retainedSources = new Set();
  const retainedImages = new Set();
  let transferred = false;
  let failed = false;
  function textureImages(texture) {
    const image = texture.source?.data || texture.image;
    return Array.isArray(image) ? image.flat(Infinity) : [image];
  }
  function dispose(resource) {
    if (retainedResources.has(resource) || disposedResources.has(resource)) return;
    disposedResources.add(resource);
    if (resource.isTexture && !retainedSources.has(resource.source)) {
      for (const image of textureImages(resource)) {
        if (image && typeof image.close === 'function' && !retainedImages.has(image) && !closedImages.has(image)) {
          closedImages.add(image);
          image.close();
        }
      }
    }
    resource.dispose?.();
  }
  function add(resource) {
    if (!resource || resources.has(resource)) return;
    resources.add(resource);
    if (failed || transferred) dispose(resource);
  }
  function track(value) {
    if (!value) return value;
    if (Array.isArray(value)) { value.forEach(track); return value; }
    if (value.isObject3D) {
      value.traverse((object) => {
        track(object.geometry);
        track(object.material);
        if (object.skeleton) add(object.skeleton);
      });
    } else if (value.isMaterial) {
      for (const property of Object.values(value)) {
        if (property?.isTexture) track(property);
      }
      for (const uniform of Object.values(value.uniforms || {})) {
        if (uniform.value?.isTexture) track(uniform.value);
      }
      add(value);
    } else if (value.isTexture || value.isBufferGeometry) {
      add(value);
    }
    return value;
  }
  return {
    track,
    fail() {
      if (failed) return;
      failed = true;
      for (const resource of resources) dispose(resource);
    },
    // Dispose material variants created by OBJ/FBX but unused by the resulting scene.
    retain(root) {
      const owned = createResourceTracker();
      owned.track(root);
      const retained = owned.resources;
      // Texture.clone() shares its Source, while independent Sources may also share
      // the same ImageBitmap. Protect both ownership levels before freeing variants.
      for (const resource of retained) {
        retainedResources.add(resource);
        if (resource.isTexture) {
          retainedSources.add(resource.source);
          for (const image of textureImages(resource)) retainedImages.add(image);
        }
      }
      transferred = true;
      for (const resource of resources) {
        if (!retained.has(resource)) dispose(resource);
      }
      resources.clear();
    },
    resources,
  };
}
