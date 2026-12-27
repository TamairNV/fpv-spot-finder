// Reads our own .glb files (public/models). Not a general glTF reader: one buffer, triangles, no animation, no sparse data.
// three.js' own loader would add 23 KB (gzipped) to do the same for a single file.
const TYPES = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const WIDTH = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const FULL = { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 };

// -> { meshes: { name: { position, normal, uv (Float32Array), index } }, images: [{ type, bytes }], material }
export function readGlb(buffer) {
  const v = new DataView(buffer);
  if (buffer.byteLength < 28 || v.getUint32(0, true) !== 0x46546c67 || v.getUint32(4, true) !== 2) throw new Error('not a glb file');
  const len = v.getUint32(12, true), doc = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, len))), bin = 20 + len + 8;
  const seen = new Map();
  const read = (i) => {
    if (i == null) return null;
    if (seen.has(i)) return seen.get(i);
    const a = doc.accessors[i], b = doc.bufferViews[a.bufferView], T = TYPES[a.componentType], n = WIDTH[a.type];
    const step = b.byteStride ? b.byteStride / T.BYTES_PER_ELEMENT : n, src = new T(buffer, bin + (b.byteOffset || 0) + (a.byteOffset || 0), (a.count - 1) * step + n);
    let out;
    if (n === 1) out = src.slice();
    else {
      const k = a.normalized ? 1 / FULL[a.componentType] : 1;
      out = new Float32Array(a.count * n);
      for (let j = 0; j < a.count; j++) for (let c = 0; c < n; c++) out[j * n + c] = Math.max(-1, src[j * step + c] * k) || 0;
    }
    seen.set(i, out);
    return out;
  };
  const meshes = {}, moved = new Map();
  for (const node of doc.nodes) {
    if (node.mesh == null) continue;
    const p = doc.meshes[node.mesh].primitives[0], key = [p.attributes.POSITION, node.translation, node.scale].join();
    if (!moved.has(key)) {          // out of the packed units into metres, once for all versions that share their points
      const at = node.translation || [0, 0, 0], s = node.scale || [1, 1, 1];
      moved.set(key, read(p.attributes.POSITION).map((x, i) => x * s[i % 3] + at[i % 3]));
    }
    meshes[node.name] = { position: moved.get(key), normal: read(p.attributes.NORMAL), uv: read(p.attributes.TEXCOORD_0), index: read(p.indices) };
  }
  const images = (doc.images || []).map((im) => { const b = doc.bufferViews[im.bufferView]; return { type: im.mimeType, bytes: new Uint8Array(buffer, bin + (b.byteOffset || 0), b.byteLength) }; });
  return { meshes, images, material: doc.materials?.[0] || null };
}
