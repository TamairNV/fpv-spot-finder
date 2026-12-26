// The platform you take off from (simworld.js platform() says where and how high): a round landing board, level on any slope
import * as THREE from 'three';

const GAP = 0.004;

function face() {
  const c = document.createElement('canvas'), n = (c.width = c.height = 512), g = c.getContext('2d'), h = n / 2;
  g.fillStyle = '#2b2e2c'; g.fillRect(0, 0, n, n);
  for (let i = 0; i < 9000; i++) { g.fillStyle = `rgba(${i % 2 ? '255,255,255' : '0,0,0'},${0.03 + 0.05 * ((i * 0.618) % 1)})`; g.fillRect((i * 0.7548776 * n) % n, (i * 0.5698403 * n) % n, 2, 2); }          // rubber, not paint
  g.strokeStyle = '#c6ff33'; g.lineWidth = 22; g.beginPath(); g.arc(h, h, h - 34, 0, 7); g.stroke();
  g.lineWidth = 5; g.beginPath(); g.arc(h, h, h * 0.5, 0, 7); g.stroke();
  g.fillStyle = '#c6ff33'; g.beginPath(); g.moveTo(h, h * 0.2); g.lineTo(h + 26, h * 0.2 + 40); g.lineTo(h - 26, h * 0.2 + 40); g.fill();          // the way it looks
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}

export class PadMesh {
  constructor() {
    const side = new THREE.MeshStandardMaterial({ color: 0x4a4d49, roughness: 0.95 }), top = new THREE.MeshStandardMaterial({ map: face(), roughness: 0.85 });
    this.mesh = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 48), [side, top, side]);
    this.mesh.receiveShadow = true;
  }

  /** heading: degrees, as the quad stands */
  lay(o, heading) {
    this.mesh.scale.set(o.r, o.y - o.low, o.r); this.mesh.position.set(o.x, (o.y + o.low) / 2 - GAP, o.z); this.mesh.rotation.y = Math.PI / 2 - (heading * Math.PI) / 180; this.mesh.updateMatrixWorld();
  }

  dispose() { this.mesh.removeFromParent(); this.mesh.geometry.dispose(); for (const m of this.mesh.material) { m.map?.dispose(); m.dispose(); } }
}
