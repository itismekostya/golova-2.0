const VERTEX_SHADER = `
#ifdef GLYPH
attribute vec4 glyphColor;
varying vec2 vAtlasUv;
#else
attribute vec4 instanceBounds;
attribute vec4 instanceColor;
#endif
varying vec4 vColor;

void main() {
  #ifdef GLYPH
  vColor = glyphColor;
  vAtlasUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  #else
  vColor = instanceColor;
  vec2 world = instanceBounds.xy + position.xy * instanceBounds.zw;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(world, 0.0, 1.0);
  #endif
}
`;

const FRAGMENT_SHADER = `
varying vec4 vColor;
#ifdef GLYPH
uniform sampler2D map;
uniform vec2 atlasSize;
varying vec2 vAtlasUv;

float median(float r, float g, float b) {
  return max(min(r, g), min(max(r, g), b));
}
#endif

void main() {
  #ifdef GLYPH
  vec3 sampleColor = texture2D(map, vAtlasUv).rgb;
  float signedDistance = median(sampleColor.r, sampleColor.g, sampleColor.b) - 0.5;
  vec2 unitRange = vec2(4.0) / atlasSize;
  vec2 screenTexSize = vec2(1.0) / fwidth(vAtlasUv);
  float screenPxRange = max(0.5 * dot(unitRange, screenTexSize), 1.0);
  float alpha = clamp(signedDistance * screenPxRange + 0.5, 0.0, 1.0);
  if (alpha <= 0.01) discard;
  gl_FragColor = vec4(vColor.rgb, alpha * vColor.a);
  #else
  gl_FragColor = vColor;
  #include <colorspace_fragment>
  #endif
}
`;

function createGlyphLayout(font) {
  const glyphs = new Map(font.chars.map((glyph) => [glyph.char ?? String.fromCodePoint(glyph.id), glyph]));
  const kernings = new Map(font.kernings.map(({ first, second, amount }) => [`${first}:${second}`, amount]));
  const sourceSize = Math.abs(font.info.size);
  const { lineHeight, scaleW, scaleH } = font.common;
  return (text) => {
    const layout = [];
    let cursor = 0;
    let line = 0;
    let previous;
    for (const char of text) {
      if (char === "\n") {
        cursor = 0;
        line += 1;
        previous = undefined;
        continue;
      }
      const glyph = glyphs.get(char) || glyphs.get("?") || glyphs.get(" ");
      if (!glyph) {
        cursor += sourceSize * 0.5;
        previous = undefined;
        continue;
      }
      cursor += kernings.get(`${previous}:${glyph.id}`) || 0;
      if (glyph.width > 0 && glyph.height > 0) {
        layout.push({
          x: (cursor + glyph.xoffset) / sourceSize,
          y: (lineHeight * (0.5 - line) - glyph.yoffset - glyph.height) / sourceSize,
          width: glyph.width / sourceSize,
          height: glyph.height / sourceSize,
          u0: glyph.x / scaleW,
          v0: (glyph.y + glyph.height) / scaleH,
          u1: (glyph.x + glyph.width) / scaleW,
          v1: glyph.y / scaleH
        });
      }
      cursor += glyph.xadvance || sourceSize * 0.5;
      previous = glyph.id;
    }
    return layout;
  };
}

export function createGraphLabelBatches(Three, scene, font, onMeshCreated) {
  const layouts = new Map();
  const layoutGlyphs = createGlyphLayout(font);
  const batches = new Map();
  const color = new Three.Color();
  const shapes = {
    sdfRect: new Three.PlaneGeometry(1, 1),
    sdfDot: new Three.CircleGeometry(1, 32)
  };
  const atlas = { value: null };
  const materialOptions = {
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    toneMapped: false
  };
  const textMaterial = new Three.ShaderMaterial({
    ...materialOptions,
    defines: { GLYPH: 1 },
    uniforms: { map: atlas, atlasSize: { value: new Three.Vector2(font.common.scaleW, font.common.scaleH) } }
  });
  const shapeMaterial = new Three.ShaderMaterial(materialOptions);

  function ensureCapacity(batch) {
    if (batch.count <= batch.capacity) return false;
    batch.capacity = Math.max(64, batch.count, batch.capacity * 2);
    let geometry;
    if (batch.kind === "sdfText") {
      geometry = new Three.BufferGeometry();
      for (const [attribute, size] of [["position", 3], ["uv", 2], ["glyphColor", 4]]) {
        geometry.setAttribute(attribute, new Three.BufferAttribute(new Float32Array(batch.capacity * 4 * size), size)
          .setUsage(Three.DynamicDrawUsage));
      }
      const indices = new (batch.capacity * 4 <= 65536 ? Uint16Array : Uint32Array)(batch.capacity * 6);
      for (let i = 0; i < batch.capacity; i += 1) {
        const v = i * 4;
        indices.set([v, v + 1, v + 2, v + 2, v + 1, v + 3], i * 6);
      }
      geometry.setIndex(new Three.BufferAttribute(indices, 1));
    } else {
      geometry = new Three.InstancedBufferGeometry().copy(shapes[batch.kind]);
      for (const attribute of ["instanceBounds", "instanceColor"]) {
        geometry.setAttribute(attribute, new Three.InstancedBufferAttribute(new Float32Array(batch.capacity * 4), 4)
          .setUsage(Three.DynamicDrawUsage));
      }
    }
    batch.mesh.geometry.dispose();
    batch.mesh.geometry = geometry;
    return true;
  }

  function update(items, texture) {
    atlas.value = texture;
    for (const batch of batches.values()) {
      batch.entries.length = 0;
      batch.count = 0;
      batch.mesh.visible = false;
    }
    let rendered = 0;
    for (const item of items) {
      const kind = item?.kind;
      const isText = kind === "sdfText";
      if ((!isText && !Object.hasOwn(shapes, kind)) || item.opacity <= 0.001) continue;
      if (isText && (!texture || !item.text)) continue;
      const order = Math.round(Number(item.renderOrder) || (isText ? 90 : kind === "sdfDot" ? 86 : 78));
      const z = Number(item.z) || (kind === "sdfRect" ? 1 : 2);
      const key = `${kind}:${order}:${z}`;
      let glyphs;
      if (isText) {
        glyphs = layouts.get(item.text);
        if (!glyphs) {
          glyphs = layoutGlyphs(item.text);
          if (layouts.size >= 4096) layouts.delete(layouts.keys().next().value);
          layouts.set(item.text, glyphs);
        }
        if (!glyphs.length) continue;
      }
      let batch = batches.get(key);
      if (!batch) {
        const mesh = new Three.Mesh(new Three.BufferGeometry(), isText ? textMaterial : shapeMaterial);
        mesh.frustumCulled = false;
        mesh.renderOrder = order;
        mesh.position.z = z;
        scene.add(mesh);
        batch = { mesh, kind, entries: [], lastEntries: [], capacity: 0, count: 0 };
        batches.set(key, batch);
        onMeshCreated();
      }
      batch.entries.push({ item, glyphs });
      batch.count += isText ? glyphs.length : 1;
      rendered += 1;
    }

    for (const batch of batches.values()) {
      if (!batch.count) continue;
      const resized = ensureCapacity(batch);
      const geometry = batch.mesh.geometry;
      const isText = batch.kind === "sdfText";
      const bounds = geometry.getAttribute(isText ? "position" : "instanceBounds");
      const colors = geometry.getAttribute(isText ? "glyphColor" : "instanceColor");
      const atlasUvs = geometry.getAttribute("uv");
      const verticesPerEntry = isText ? 4 : 1;
      const uploads = new Map();
      const changed = (attribute, start, end) => {
        const range = uploads.get(attribute);
        if (range) range.end = end;
        else uploads.set(attribute, { start, end });
      };
      let instance = 0;
      for (const [index, entry] of batch.entries.entries()) {
        const { item, glyphs } = entry;
        const previous = batch.lastEntries[index];
        const end = instance + (glyphs?.length || 1);
        entry.firstInstance = instance;
        const relocated = resized || previous?.firstInstance !== instance || previous.glyphs !== glyphs;
        const old = previous?.item;
        const x = Number(item.x) || 0;
        const y = -(Number(item.y) || 0);
        const moved = relocated || x !== (Number(old.x) || 0) || y !== -(Number(old.y) || 0) ||
          item.fontSize !== old.fontSize || item.width !== old.width || item.height !== old.height || item.radius !== old.radius ||
          item.italic !== old.italic;
        if (moved) {
          if (glyphs) {
            const fontSize = Math.max(0.0001, Number(item.fontSize) || 1);
            const slant = item.italic ? 0.19 : 0;
            for (const [offset, glyph] of glyphs.entries()) {
              const v = (instance + offset) * 4;
              const left = x + glyph.x * fontSize;
              const bottom = y + glyph.y * fontSize;
              const right = left + glyph.width * fontSize;
              const top = bottom + glyph.height * fontSize;
              const topShift = (top - y) * slant;
              const bottomShift = (bottom - y) * slant;
              bounds.setXYZ(v, left + topShift, top, 0);
              bounds.setXYZ(v + 1, left + bottomShift, bottom, 0);
              bounds.setXYZ(v + 2, right + topShift, top, 0);
              bounds.setXYZ(v + 3, right + bottomShift, bottom, 0);
            }
          } else {
            const width = Math.max(0.0001, Number(item.radius ?? item.width) || 0);
            const height = Math.max(0.0001, Number(item.radius ?? item.height) || 0);
            bounds.setXYZW(instance, x, y, width, height);
          }
          changed(bounds, instance, end);
        }
        if (relocated && glyphs) {
          for (const [offset, glyph] of glyphs.entries()) {
            const v = (instance + offset) * 4;
            atlasUvs.setXY(v, glyph.u0, glyph.v1);
            atlasUvs.setXY(v + 1, glyph.u0, glyph.v0);
            atlasUvs.setXY(v + 2, glyph.u1, glyph.v1);
            atlasUvs.setXY(v + 3, glyph.u1, glyph.v0);
          }
          changed(atlasUvs, instance, end);
        }
        if (relocated || item.color !== old.color || item.opacity !== old.opacity) {
          const hex = typeof item.color === "string" ? Number.parseInt(item.color.replace(/^#/, ""), 16) : item.color;
          color.setHex(Number.isFinite(hex) ? hex : 0x000000);
          const opacity = Three.MathUtils.clamp(item.opacity ?? 1, 0, 1);
          for (let i = instance * verticesPerEntry; i < end * verticesPerEntry; i += 1) {
            colors.setXYZW(i, color.r, color.g, color.b, opacity);
          }
          changed(colors, instance, end);
        }
        instance = end;
      }
      for (const [attribute, { start, end }] of uploads) {
        attribute.clearUpdateRanges();
        const stride = verticesPerEntry * attribute.itemSize;
        attribute.addUpdateRange(start * stride, (end - start) * stride);
        attribute.needsUpdate = true;
      }
      if (isText) geometry.setDrawRange(0, instance * 6);
      else geometry.instanceCount = instance;
      batch.mesh.visible = true;
      [batch.entries, batch.lastEntries] = [batch.lastEntries, batch.entries];
    }
    return rendered;
  }

  function clear() {
    const count = batches.size;
    for (const { mesh } of batches.values()) {
      scene.remove(mesh);
      mesh.geometry.dispose();
    }
    batches.clear();
    layouts.clear();
    atlas.value = null;
    return count;
  }

  return {
    update,
    clear,
    dispose() {
      clear();
      for (const geometry of Object.values(shapes)) geometry.dispose();
      textMaterial.dispose();
      shapeMaterial.dispose();
    }
  };
}
