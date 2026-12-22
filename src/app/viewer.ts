import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { ModelData, Vec3 } from '../shared/types';

export interface Pick { part: number; face: number; point: Vec3; normal: Vec3 }
export type ViewName = 'iso' | 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom';

interface PartView {
  group: THREE.Group;
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  lines: THREE.LineSegments;
  base: Float32Array;
}

const DIR: Record<ViewName, Vec3> = {
  iso: [-0.75, -1, 0.7], front: [0, -1, 0], back: [0, 1, 0], left: [-1, 0, 0], right: [1, 0, 0], top: [0, -0.0001, 1], bottom: [0, -0.0001, -1],
};

const MATS = [[160, 120], [220, 160], [300, 220], [450, 300], [600, 450], [900, 600], [1200, 900], [2000, 1500]];

function printMat(w: number, h: number, colors: { mat: string; print: string }): HTMLCanvasElement {
  const px = 2048 / w, c = document.createElement('canvas');
  c.width = 2048;
  c.height = Math.round(h * px);
  const g = c.getContext('2d')!, small = w > 700 ? 50 : 10, big = small * 5, edge = small === 10 ? 10 : 50;
  g.fillStyle = colors.mat;
  g.beginPath();
  g.roundRect(0, 0, c.width, c.height, 5 * px * (w / 300));
  g.fill();
  g.strokeStyle = g.fillStyle = colors.print;
  g.font = `600 ${Math.max(20, small * 0.36 * px)}px 'Atkinson Hyperlegible Next Variable', sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const line = (x0: number, y0: number, x1: number, y1: number, width: number, alpha: number) => {
    g.globalAlpha = alpha;
    g.lineWidth = width;
    g.beginPath();
    g.moveTo(x0 * px, c.height - y0 * px);
    g.lineTo(x1 * px, c.height - y1 * px);
    g.stroke();
  };
  for (const [len, across, flip] of [[w, h, false], [h, w, true]] as const) {
    const n = Math.floor((len - edge * 2) / small);
    for (let i = 0; i <= n; i++) {
      const v = edge + i * small, main = i % (big / small) === 0;
      const at = (a: number, b: number): [number, number] => (flip ? [b, a] : [a, b]);
      line(...at(v, edge), ...at(v, edge + Math.floor((across - edge * 2) / small) * small), main ? 3 : 1.5, main ? 0.75 : 0.32);
      for (let k = 1; k < 10 && i < n; k++) line(...at(v + (k * small) / 10, edge), ...at(v + (k * small) / 10, edge - (small / 10) * (k === 5 ? 2.4 : 1.5)), 1.2, 0.6);
      if (main) {
        g.globalAlpha = 0.95;
        const [x, y] = at(v, edge * 0.42);
        g.fillText(String((i * small) / 10), x * px, c.height - y * px);
      }
    }
  }
  return c;
}

/** The 3D stage. It draws only when something changed. */
export class Viewer {
  readonly renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(32, 1, 0.5, 20000);
  private controls: OrbitControls;
  private root = new THREE.Group();
  private helpers = new THREE.Group();
  private marks = new THREE.Group();
  private parts: PartView[] = [];
  private box = new THREE.Box3();
  private sun = new THREE.DirectionalLight(0xffffff, 2.1);
  private queued = false;
  private explode = 0;
  private offsets: THREE.Vector3[] = [];
  private disposed = false;
  private colors = { desk: '#e3e8e4', mat: '#2b7a61', print: '#b9e0d0', edge: '#16211d' };
  /** Called after every drawn frame, so HTML labels can follow the model. */
  onFrame?: () => void;
  onPick?: (p: Pick | null, e: PointerEvent) => void;

  constructor(readonly canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: false });
    this.renderer.setPixelRatio(Math.min(2, devicePixelRatio));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.camera.up.set(0, 0, 1);
    this.scene.add(this.root, this.helpers, this.marks);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x8f9aa3, 1.5));
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.radius = 5;
    this.scene.add(this.sun, this.sun.target);
    const fill = new THREE.DirectionalLight(0xffffff, 0.9);
    fill.position.set(0.15, -1, 0.25);
    this.scene.add(fill);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = false;
    this.controls.addEventListener('change', () => this.invalidate());
    this.camera.position.set(-200, -260, 180);
    let down: { x: number; y: number } | null = null;
    canvas.addEventListener('pointerdown', (e) => (down = { x: e.clientX, y: e.clientY }));
    canvas.addEventListener('pointerup', (e) => {
      if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 5) this.onPick?.(this.pick(e.clientX, e.clientY), e);
      down = null;
    });
    canvas.addEventListener('keydown', (e) => this.key(e));
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement!);
    this.resize();
  }

  setColors(c: Partial<Viewer['colors']>): void {
    Object.assign(this.colors, c);
    this.scene.background = new THREE.Color(this.colors.desk);
    for (const p of this.parts) (p.lines.material as THREE.LineBasicMaterial).color.set(this.colors.edge);
    this.drawPlate();
    this.invalidate();
  }

  private resize(): void {
    const r = this.canvas.parentElement!.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    this.renderer.setSize(r.width, r.height, false);
    this.camera.aspect = r.width / r.height;
    this.camera.updateProjectionMatrix();
    this.invalidate();
  }

  private key(e: KeyboardEvent): void {
    const s = new THREE.Spherical();
    const target = this.controls.target;
    const v = this.camera.position.clone().sub(target);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 1, 0));
    s.setFromVector3(v.applyQuaternion(q));
    const step = 0.12;
    if (e.key === 'ArrowLeft') s.theta -= step;
    else if (e.key === 'ArrowRight') s.theta += step;
    else if (e.key === 'ArrowUp') s.phi -= step;
    else if (e.key === 'ArrowDown') s.phi += step;
    else if (e.key === '+' || e.key === '=') s.radius *= 0.9;
    else if (e.key === '-') s.radius *= 1.1;
    else if (e.key === '0') return void (e.preventDefault(), this.fit());
    else return;
    e.preventDefault();
    s.makeSafe();
    this.camera.position.copy(target).add(new THREE.Vector3().setFromSpherical(s).applyQuaternion(q.invert()));
    this.camera.lookAt(target);
    this.controls.update();
    this.invalidate();
  }

  invalidate(): void {
    if (this.queued || this.disposed) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      if (this.disposed) return;
      this.renderer.render(this.scene, this.camera);
      this.onFrame?.();
    });
  }

  setModel(model: ModelData | null, keepCamera: boolean): void {
    const before = this.box.clone();
    for (const p of this.parts) {
      p.mesh.geometry.dispose();
      p.mesh.material.dispose();
      p.lines.geometry.dispose();
    }
    this.root.clear();
    this.marks.clear();
    this.parts = [];
    this.box.makeEmpty();
    for (const part of model?.parts ?? []) {
      const g = new THREE.BufferGeometry();
      const base = part.mesh.positions;
      g.setAttribute('position', new THREE.BufferAttribute(base.slice(), 3));
      g.setAttribute('normal', new THREE.BufferAttribute(part.mesh.normals, 3));
      g.setIndex(new THREE.BufferAttribute(part.mesh.indices, 1));
      const mat = new THREE.MeshStandardMaterial({ color: part.color, roughness: 0.62, metalness: 0.02, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(g, mat);
      mesh.castShadow = mesh.receiveShadow = true;
      const eg = new THREE.BufferGeometry();
      eg.setAttribute('position', new THREE.BufferAttribute(part.mesh.edges, 3));
      const lines = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: this.colors.edge, transparent: true, opacity: 0.5 }));
      const group = new THREE.Group();
      group.matrixAutoUpdate = false;
      group.add(mesh, lines);
      this.root.add(group);
      this.parts.push({ group, mesh, lines, base });
      this.box.expandByPoint(new THREE.Vector3(...part.min)).expandByPoint(new THREE.Vector3(...part.max));
    }
    this.autoOffsets(model);
    this.applyExplode();
    this.drawPlate();
    if (!keepCamera) this.view('iso');
    else if (!before.isEmpty() && !this.box.isEmpty()) {
      // Small changes leave the view alone. A model of another size or in another place is brought back into view.
      const a = before.getSize(new THREE.Vector3()).length(), b = this.box.getSize(new THREE.Vector3()).length();
      const moved = before.getCenter(new THREE.Vector3()).distanceTo(this.box.getCenter(new THREE.Vector3()));
      if (b > a * 1.4 || b < a * 0.65 || moved > b * 0.35) this.fit();
    }
    this.shadows();
    this.invalidate();
  }

  private shadows(): void {
    if (this.box.isEmpty()) return;
    const c = this.box.getCenter(new THREE.Vector3());
    const r = this.box.getSize(new THREE.Vector3()).length() * (0.8 + this.explode) + 10;
    this.sun.position.set(c.x - r * 0.6, c.y - r * 0.5, c.z + r * 1.5);
    this.sun.target.position.copy(c);
    const cam = this.sun.shadow.camera;
    cam.left = cam.bottom = -r; cam.right = cam.top = r; cam.near = 0.1; cam.far = r * 4;
    cam.updateProjectionMatrix();
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = r * 0.002;
    this.renderer.shadowMap.needsUpdate = true;
  }

  /** The model lies on a cutting mat of a real size. Its print is true to scale, with numbers in centimetres. */
  private drawPlate(): void {
    for (const o of [...this.helpers.children] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>[]) {
      o.geometry.dispose();
      o.material.map?.dispose();
      o.material.dispose();
      this.helpers.remove(o);
    }
    const empty = this.box.isEmpty();
    const c = empty ? new THREE.Vector3() : this.box.getCenter(new THREE.Vector3());
    const size = empty ? new THREE.Vector3(120, 90, 0) : this.box.getSize(new THREE.Vector3());
    const [w, h] = MATS.find(([w, h]) => w >= size.x * 1.7 + 40 && h >= size.y * 1.7 + 40) ?? [Math.ceil((size.x * 1.7) / 500) * 500, Math.ceil((size.y * 1.7) / 500) * 500];
    const z = (empty ? 0 : this.box.min.z) - 0.05;
    const map = new THREE.CanvasTexture(printMat(w, h, this.colors));
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    const flat = new THREE.PlaneGeometry(w, h);
    // One-sided, so that the model stays visible from below.
    const mat = new THREE.Mesh(flat, new THREE.MeshBasicMaterial({ map, transparent: true, toneMapped: false }));
    mat.position.set(c.x, c.y, z);
    const shade = new THREE.Mesh(new THREE.PlaneGeometry(w * 3, h * 3), new THREE.ShadowMaterial({ opacity: 0.26 }));
    shade.position.set(c.x, c.y, z + 0.01);
    shade.receiveShadow = true;
    mat.renderOrder = -2;
    shade.renderOrder = -1;
    this.helpers.add(mat, shade);
  }

  private autoOffsets(model: ModelData | null): void {
    const c = this.box.getCenter(new THREE.Vector3());
    const size = this.box.getSize(new THREE.Vector3()).length();
    this.offsets = (model?.parts ?? []).map((p, i, all) => {
      if (all.length < 2) return new THREE.Vector3();
      const pc = new THREE.Vector3((p.min[0] + p.max[0]) / 2, (p.min[1] + p.max[1]) / 2, (p.min[2] + p.max[2]) / 2);
      const d = pc.sub(c);
      const fromStep = model!.steps.find((s) => s.from && s.parts.includes(p.name))?.from;
      if (fromStep) return new THREE.Vector3(...fromStep);
      return d.length() < size * 0.02 ? new THREE.Vector3() : d.multiplyScalar(0.9);
    });
  }

  setExplode(v: number): void {
    this.explode = v;
    this.applyExplode();
    this.shadows();
    this.invalidate();
  }

  private applyExplode(): void {
    this.parts.forEach((p, i) => {
      p.group.matrix.makeTranslation(this.offsets[i].clone().multiplyScalar(this.explode));
      p.group.matrixWorldNeedsUpdate = true;
    });
  }

  /** Positions for one assembly step: earlier parts in place, current parts lifted by `lift`, later parts hidden. */
  showStep(state: { visible: boolean; offset?: Vec3; ghost?: boolean }[] | null): void {
    this.parts.forEach((p, i) => {
      const s = state?.[i];
      p.group.visible = s ? s.visible : true;
      const o = s?.offset;
      p.group.matrix.makeTranslation(o?.[0] ?? 0, o?.[1] ?? 0, o?.[2] ?? 0);
      if (!state) p.group.matrix.makeTranslation(this.offsets[i].clone().multiplyScalar(this.explode));
      p.group.matrixWorldNeedsUpdate = true;
    });
    this.renderer.shadowMap.needsUpdate = true;
    this.invalidate();
  }

  /** Motion frame: position in mm and quaternion (w x y z) per part. */
  setPoses(poses: Float32Array | null, offset = 0): void {
    const q = new THREE.Quaternion(), t = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);
    this.parts.forEach((p, i) => {
      if (!poses) p.group.matrix.identity();
      else {
        const k = offset + i * 7;
        t.set(poses[k], poses[k + 1], poses[k + 2]);
        q.set(poses[k + 4], poses[k + 5], poses[k + 6], poses[k + 3]);
        p.group.matrix.compose(t, q, one);
      }
      p.group.matrixWorldNeedsUpdate = true;
    });
    this.renderer.shadowMap.needsUpdate = true;
    this.invalidate();
  }

  private fields = new THREE.Group();
  private fieldParts: { base: Float32Array; shift: Float32Array; mesh: THREE.Mesh }[] = [];

  /** Shows results on their own finer surfaces. Parts without results become see-through. */
  showFields(list: { part: number; positions: Float32Array; normals: Float32Array; indices: Uint32Array; shift: Float32Array; colors: Float32Array }[] | null): void {
    for (const f of this.fieldParts) f.mesh.geometry.dispose();
    this.fields.clear();
    this.fieldParts = [];
    const shown = new Set(list?.map((f) => f.part));
    this.parts.forEach((p, i) => {
      p.group.visible = !shown.has(i);
      p.mesh.material.transparent = !!list;
      p.mesh.material.opacity = list ? 0.18 : 1;
      p.mesh.material.depthWrite = !list;
      p.mesh.castShadow = !list;
      p.mesh.material.needsUpdate = true;
    });
    for (const f of list ?? []) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(f.positions.slice(), 3));
      g.setAttribute('normal', new THREE.BufferAttribute(f.normals, 3));
      g.setAttribute('color', new THREE.BufferAttribute(f.colors, 3));
      g.setIndex(new THREE.BufferAttribute(f.indices, 1));
      // Unlit, so that a colour on the model is exactly the colour in the legend.
      const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }));
      mesh.castShadow = true;
      mesh.name = String(f.part);
      this.fields.add(mesh);
      this.fieldParts.push({ base: f.positions, shift: f.shift, mesh });
      const edges = this.parts[f.part]?.lines;
      if (edges) this.fields.add(new THREE.LineSegments(edges.geometry, edges.material));
    }
    if (!this.fields.parent) this.scene.add(this.fields);
    this.renderer.shadowMap.needsUpdate = true;
    this.invalidate();
  }
  setExaggeration(k: number): void {
    for (const f of this.fieldParts) {
      const pos = f.mesh.geometry.getAttribute('position') as THREE.BufferAttribute, a = pos.array as Float32Array;
      for (let i = 0; i < a.length; i++) a[i] = f.base[i] + f.shift[i] * k;
      pos.needsUpdate = true;
      f.mesh.geometry.computeBoundingSphere();
    }
    this.fields.children.forEach((c) => c instanceof THREE.LineSegments && (c.visible = k === 0));
    this.renderer.shadowMap.needsUpdate = true;
    this.invalidate();
  }
  /** Zooms out if parts leave the picture, for example an opened lid. */
  include(min: Vec3, max: Vec3): void {
    if (this.box.isEmpty()) return;
    const all = this.box.clone().union(new THREE.Box3(new THREE.Vector3(...min), new THREE.Vector3(...max)));
    const c = all.getCenter(new THREE.Vector3()), r = Math.min(all.getSize(new THREE.Vector3()).length() / 2, this.box.getSize(new THREE.Vector3()).length() * 2);
    const fov = (this.camera.fov * Math.PI) / 180;
    const need = (r * 1.05) / Math.sin(Math.min(fov, 2 * Math.atan(Math.tan(fov / 2) * this.camera.aspect)) / 2);
    const d = this.camera.position.clone().sub(this.controls.target);
    if (d.length() >= need) return;
    this.controls.target.copy(c);
    this.camera.position.copy(c).addScaledVector(d.normalize(), need);
    this.controls.update();
    this.invalidate();
  }
  partColors: string[] = [];

  /** Outlines faces, for example the held and the loaded ones. */
  markFaces(list: { part: number; faces: number[]; color: string }[]): void {
    for (const o of [...this.marks.children]) {
      (o as THREE.Mesh).geometry?.dispose();
      this.marks.remove(o);
    }
    for (const m of list) {
      const p = this.parts[m.part];
      if (!p) continue;
      const set = new Set(m.faces);
      const ix = p.mesh.geometry.getIndex()!.array;
      const faceOf = this.faceOf[m.part];
      const out: number[] = [];
      for (let t = 0; t < faceOf.length; t++) if (set.has(faceOf[t])) out.push(ix[t * 3], ix[t * 3 + 1], ix[t * 3 + 2]);
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', p.mesh.geometry.getAttribute('position'));
      g.setIndex(out);
      const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: m.color, transparent: true, opacity: 0.6, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, depthWrite: false }));
      mesh.matrixAutoUpdate = false;
      mesh.matrix = p.group.matrix;
      this.marks.add(mesh);
    }
    this.invalidate();
  }
  faceOf: Uint32Array[] = [];

  arrow(from: Vec3 | null, dir?: Vec3, color = '#b3261e'): void {
    for (const o of this.scene.children.filter((c) => c.name === 'arrow')) this.scene.remove(o);
    if (from && dir) {
      const d = new THREE.Vector3(...dir);
      const len = this.box.getSize(new THREE.Vector3()).length() * 0.22;
      if (d.length() > 0) {
        d.normalize();
        const a = new THREE.ArrowHelper(d, new THREE.Vector3(...from).addScaledVector(d, -len), len, color, len * 0.25, len * 0.12);
        a.name = 'arrow';
        this.scene.add(a);
      }
    }
    this.invalidate();
  }

  pick(clientX: number, clientY: number): Pick | null {
    const r = this.canvas.getBoundingClientRect();
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1), this.camera);
    const hit = ray.intersectObjects(this.parts.filter((p) => p.group.visible).map((p) => p.mesh), false)[0];
    if (!hit || hit.faceIndex == null) return null;
    const part = this.parts.findIndex((p) => p.mesh === hit.object);
    const local = hit.object.worldToLocal(hit.point.clone());
    const nor = hit.face!.normal;
    return { part, face: this.faceOf[part][hit.faceIndex], point: [local.x, local.y, local.z], normal: [nor.x, nor.y, nor.z] };
  }

  /** Screen position of a model point, or null when it is behind the camera. */
  project(p: Vec3, part?: number): { x: number; y: number } | null {
    const v = new THREE.Vector3(...p);
    if (part !== undefined && this.parts[part]) v.applyMatrix4(this.parts[part].group.matrix);
    v.project(this.camera);
    if (v.z > 1) return null;
    const r = this.canvas.getBoundingClientRect();
    return { x: ((v.x + 1) / 2) * r.width, y: ((1 - v.y) / 2) * r.height };
  }

  get bounds(): { min: Vec3; max: Vec3 } | null {
    return this.box.isEmpty() ? null : { min: this.box.min.toArray() as Vec3, max: this.box.max.toArray() as Vec3 };
  }
  get cameraDirection(): Vec3 {
    return this.camera.getWorldDirection(new THREE.Vector3()).toArray() as Vec3;
  }

  view(name: ViewName): void {
    this.placeCamera(this.camera, name);
    this.controls.target.copy(this.box.isEmpty() ? new THREE.Vector3() : this.box.getCenter(new THREE.Vector3()));
    this.controls.update();
    this.invalidate();
  }
  fit(): void {
    const d = this.camera.position.clone().sub(this.controls.target).normalize();
    this.placeCamera(this.camera, d.toArray() as Vec3);
    this.controls.target.copy(this.box.isEmpty() ? new THREE.Vector3() : this.box.getCenter(new THREE.Vector3()));
    this.controls.update();
    this.invalidate();
  }

  private placeCamera(cam: THREE.PerspectiveCamera, dir: ViewName | Vec3): void {
    const c = this.box.isEmpty() ? new THREE.Vector3() : this.box.getCenter(new THREE.Vector3());
    let radius = this.box.isEmpty() ? 120 : this.box.getSize(new THREE.Vector3()).length() / 2;
    if (this.explode) radius += Math.max(0, ...this.offsets.map((o) => o.length())) * this.explode;
    const fov = (cam.fov * Math.PI) / 180;
    const dist = (radius * 1.12) / Math.sin(Math.min(fov, 2 * Math.atan(Math.tan(fov / 2) * cam.aspect)) / 2);
    const d = new THREE.Vector3(...(typeof dir === 'string' ? DIR[dir] : dir)).normalize();
    cam.position.copy(c).addScaledVector(d, dist);
    cam.near = Math.max(0.1, dist / 200);
    cam.far = dist * 20;
    cam.up.set(0, 0, 1);
    cam.lookAt(c);
    cam.updateProjectionMatrix();
  }

  /** Renders a picture without touching what the user sees. */
  snapshot(view: ViewName | Vec3 | 'current', width = 960, height = 720, type = 'image/png'): string {
    const cam = this.camera.clone();
    cam.aspect = width / height;
    if (view === 'current') cam.updateProjectionMatrix();
    else this.placeCamera(cam, view);
    const target = new THREE.WebGLRenderTarget(width, height, { samples: 4, colorSpace: THREE.SRGBColorSpace });
    this.renderer.setRenderTarget(target);
    this.renderer.shadowMap.needsUpdate = true;
    this.renderer.render(this.scene, cam);
    const px = new Uint8Array(width * height * 4);
    this.renderer.readRenderTargetPixels(target, 0, 0, width, height, px);
    this.renderer.setRenderTarget(null);
    target.dispose();
    const out = document.createElement('canvas');
    out.width = width;
    out.height = height;
    const ctx = out.getContext('2d')!;
    const img = ctx.createImageData(width, height);
    for (let y = 0; y < height; y++) img.data.set(px.subarray((height - 1 - y) * width * 4, (height - y) * width * 4), y * width * 4);
    ctx.putImageData(img, 0, 0);
    this.invalidate();
    return out.toDataURL(type, 0.88);
  }
}
