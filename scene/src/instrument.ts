import {
  ACESFilmicToneMapping, CanvasTexture, Color, CylinderGeometry, DataTexture,
  DirectionalLight, DynamicDrawUsage, Group, HemisphereLight, InstancedMesh, Mesh, MeshBasicMaterial,
  MeshStandardMaterial, Object3D, OrthographicCamera, PCFShadowMap, PlaneGeometry,
  Raycaster, RGBAFormat, Scene, SRGBColorSpace, Vector2, Vector3, WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { cancel, data, partial, rows, runs } from './model';

export type Lens = 'overview' | 'detail' | 'meters';
export const COLS = 32;
export const ROWS = 24;
export const phases = ['同维对齐', '逐维相乘', '正负归约', '等量抵消', '加入偏置'] as const;
export const checkpoints = [0, 1.48, 2.92, 3.62, 5];
export const posColor = '#265a89';
export const negColor = '#b14d3a';

const pos = new Color('#326eaa');
const neg = new Color('#c6553b');
const zero = new Color('#a9a69c');
const pale = new Color('#e6e0d0');
const maxProduct = Math.max(...rows.flatMap(row => row.products.map(Math.abs)));
const weightMax = Math.max(...data.weights.map(Math.abs));
const inputMax = Math.max(...runs.flatMap(run => run.inputs.map(Math.abs)));
export const grossRange = Math.ceil(Math.max(...rows.flatMap(row => [row.positive, -row.negative])) / 5) * 5 || 5;
export const netRange = Math.ceil(Math.max(...rows.flatMap(row => [Math.abs(row.sum), Math.abs(row.score)])) * 2) / 2 || 1;
const dz = .182;
const dx = .275;
const origins = [-4.94, -.19, 4.56];
const xCenter = -3.44;
const top = .49;
const zeroDepth = .067;
const meterX = 5.82;
const meterZ = [-3.68, 2.32];
const barWidth = 2.54;
const shellDepth = 17.0;
const ground = -.82;
const neutralWood = new MeshStandardMaterial({ color: '#e9e6dc', roughness: .95 });
const shell = new MeshStandardMaterial({ color: '#8e918b', roughness: .42, metalness: .48 });
const bevel = new MeshStandardMaterial({ color: '#c7c3b6', roughness: .46, metalness: .40 });
const gunmetal = new MeshStandardMaterial({ color: '#323a3c', roughness: .59, metalness: .36 });
const dark = new MeshStandardMaterial({ color: '#343c3d', roughness: .74 });
const insert = new MeshStandardMaterial({ color: '#c1beb2', roughness: .82 });
const ceramic = new MeshStandardMaterial({ color: '#f0ece0', roughness: .67, metalness: .06 });
const alloy = new MeshStandardMaterial({ color: '#aaa9a1', roughness: .35, metalness: .62 });
const black = new MeshStandardMaterial({ color: '#24292a', roughness: .72 });
const blue = new MeshStandardMaterial({ color: posColor, roughness: .40, metalness: .12 });
const red = new MeshStandardMaterial({ color: negColor, roughness: .50, metalness: .13 });
const gold = new MeshStandardMaterial({ color: '#c3a362', roughness: .38, metalness: .43 });
const biasMetal = new MeshStandardMaterial({ color: '#777d77', roughness: .42, metalness: .53 });
const tmp = new Object3D();
const pigment = new Color();

const clamp = (x: number) => Math.max(0, Math.min(1, x));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (x: number) => { const t = clamp(x); return t * t * (3 - 2 * t); };
const latticeX = (i: number) => xCenter + (i % COLS - (COLS - 1) * .5) * dx;
const latticeZ = (plate: number, i: number) => origins[plate] + (Math.floor(i / COLS) - (ROWS - 1) * .5) * dz;

export function numberText(value: number, signed = false, precision = 5) {
  const prefix = signed && value > 0 ? '+' : '';
  return prefix + (value === 0 ? '0' : Math.abs(value) < .001 ? value.toExponential(3) : value.toFixed(precision));
}

function box(target: Group | Scene, w: number, h: number, d: number, material: MeshStandardMaterial,
  x: number, y: number, z: number, corner = .045, shadow = true) {
  const mesh = new Mesh(new RoundedBoxGeometry(w, h, d, 2, corner), material);
  mesh.position.set(x, y, z);
  mesh.castShadow = shadow;
  mesh.receiveShadow = true;
  target.add(mesh);
  return mesh;
}

function cylinder(target: Group, radius: number, height: number, material: MeshStandardMaterial,
  x: number, y: number, z: number, segments = 16) {
  const mesh = new Mesh(new CylinderGeometry(radius, radius, height, segments), material);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  target.add(mesh);
  return mesh;
}

function bolt(target: Group, x: number, y: number, z: number, size = .08) {
  cylinder(target, size * 1.25, .018, black, x, y, z);
  cylinder(target, size, .024, alloy, x, y + .016, z, 6);
  box(target, size * 1.26, .008, .022, dark, x, y + .031, z, .003, false).rotation.y = x * 1.32;
}

function texture(w: number, h: number, draw: (ctx: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  draw(ctx);
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 6;
  return tex;
}

function surface(parent: Group, w: number, d: number, x: number, y: number, z: number,
  map: CanvasTexture, transparent = false) {
  const mesh = new Mesh(new PlaneGeometry(w, d), new MeshBasicMaterial({ map, transparent, toneMapped: false }));
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(x, y, z);
  parent.add(mesh);
  return mesh;
}

function words(parent: Group, x: number, y: number, z: number, w: number, d: number, text: string, fg = '#2f383a', bg = '#d7d2c5') {
  const label = texture(768, 112, ctx => {
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 768, 112);
    ctx.fillStyle = fg;
    ctx.font = '600 55px "Cascadia Mono", Consolas, "Microsoft YaHei", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 384, 58, 728);
  });
  return surface(parent, w, d, x, y, z, label);
}

function addContact(scene: Scene) {
  const side = 80;
  const bytes = new Uint8Array(side * side * 4);
  for (let j = 0; j < side; j++) {
    for (let i = 0; i < side; i++) {
      const x = Math.max(Math.abs((i + .5) / side * 2 - 1) - .72, 0) / .28;
      const z = Math.max(Math.abs((j + .5) / side * 2 - 1) - .64, 0) / .36;
      const a = 1 - smooth(Math.hypot(x, z));
      bytes.set([50, 43, 34, Math.round(a * .37 * 255)], 4 * (i + j * side));
    }
  }
  const map = new DataTexture(bytes, side, side, RGBAFormat);
  map.needsUpdate = true;
  const contact = new Mesh(new PlaneGeometry(25.7, 23.1), new MeshBasicMaterial({ map, transparent: true, depthWrite: false }));
  contact.rotation.x = -Math.PI / 2;
  contact.position.set(.23, ground + .015, 1.05);
  scene.add(contact);
}

function chassis(parent: Group) {
  // Shared datum: every tray and carriage is fastened to this machined base.
  box(parent, 18.9, .45, shellDepth, gunmetal, -.04, -.37, .40, .22);
  box(parent, 18.6, .12, shellDepth - .19, bevel, -.04, -.10, .40, .052);
  box(parent, 18.32, .24, shellDepth - .48, shell, -.04, .066, .40, .075);
  box(parent, 18.05, .047, shellDepth - .73, insert, -.04, .190, .40, .021);
  for (const x of [-8.51, 8.42]) for (const z of [-7.06, 7.9]) {
    cylinder(parent, .50, .25, black, x, -.69, z, 24);
    cylinder(parent, .55, .05, alloy, x, -.56, z, 24);
    bolt(parent, x, .22, z, .104);
  }
  for (const x of [-8.63, 1.85]) {
    box(parent, .27, .21, 14.36, gunmetal, x, .324, -.19, .052);
    box(parent, .11, .066, 14.26, alloy, x, .448, -.19, .023);
    for (let a = 0; a < 10; a++) bolt(parent, x, .48, -6.8 + a * 1.48, .045);
  }
  box(parent, .17, .082, 12.65, bevel, 2.36, .257, -.88, .022);
  box(parent, .044, .027, 12.53, dark, 2.36, .312, -.88, .010);
  box(parent, 5.3, .25, .56, gunmetal, 5.82, .265, 7.62, .07);
  words(parent, 5.82, .394, 7.62, 4.97, .43, 'DP–768    PRECISION COMPUTING', '#e5e0d1', '#353c3e');
  for (const x of [3.35, 8.29]) bolt(parent, x, .403, 7.62, .059);
}

function tileColor(value: number, gain: number, blank: boolean) {
  if (value === 0 || blank) return pigment.copy(zero);
  return pigment.copy(pale).lerp(value > 0 ? pos : neg, .55 + .42 * gain);
}

function gain(value: number, scale: number) {
  return Math.sqrt(Math.abs(value) / (scale || 1));
}

function tray(parent: Group, plate: number) {
  const z = origins[plate];
  box(parent, 9.64, .25, 4.60, gunmetal, xCenter, .334, z, .083);
  box(parent, 9.53, .055, 4.50, bevel, xCenter, .480, z, .020);
  box(parent, 8.90, .033, 4.38, dark, xCenter, top + .011, z, .010, false);
  for (const x of [xCenter - 4.63, xCenter + 4.63]) for (const sign of [-1, 1]) bolt(parent, x, .51, z + sign * 2.05, .060);
  const strip = texture(1024, 88, ctx => {
    ctx.fillStyle = '#b7b5a9';
    ctx.fillRect(0, 0, 1024, 88);
    ctx.strokeStyle = '#454c4c';
    ctx.fillStyle = '#293436';
    ctx.font = '25px Consolas, monospace';
    ctx.textAlign = 'center';
    for (let c = 0; c < COLS; c++) {
      const px = (c + .5) * 1024 / COLS;
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, c % 4 === 3 ? 42 : 22);
      ctx.stroke();
      if (c === 0 || c % 4 === 3) ctx.fillText(String(c + 1).padStart(2, '0'), px, 74);
    }
  });
  surface(parent, 8.81, .114, xCenter, .514, z + 2.223, strip);
  const tag = box(parent, 1.2, .095, .386, alloy, 1.79, .188, z - 1.53, .023);
  const side = ['W  权重', 'A  输入', 'B  输入'][plate];
  words(parent, tag.position.x, .239, tag.position.z, 1.13, .30, side, '#303939');
  const mesh = new InstancedMesh(new RoundedBoxGeometry(1, 1, 1, 1, .09), ceramic, data.width);
  mesh.instanceMatrix.setUsage(DynamicDrawUsage);
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  parent.add(mesh);
  return mesh;
}

function setTile(mesh: InstancedMesh, plate: number, i: number, value: number, scale: number, blank: boolean, retract: number) {
  const level = blank ? 0 : gain(value, scale);
  const lift = level * .79 * (1 - retract * .94);
  const height = zeroDepth + lift;
  tmp.position.set(latticeX(i), top + .030 + height / 2, latticeZ(plate, i));
  tmp.scale.set(.242, height, .148);
  tmp.updateMatrix();
  mesh.setMatrixAt(i, tmp.matrix);
  mesh.setColorAt(i, tileColor(value, level, blank).lerp(zero, retract * .65));
}

function gantry(parent: Group) {
  const group = new Group();
  parent.add(group);
  for (const z of origins) {
    box(group, .314, .14, .29, dark, -8.63, .537, z, .037);
    box(group, .31, .14, .29, dark, 1.85, .537, z, .037);
    for (const x of [-8.63, 1.85]) box(group, .103, .94, .105, alloy, x, 1.07, z, .029);
    box(group, 10.45, .070, .098, alloy, xCenter + .034, 1.55, z, .019);
    box(group, 9.55, .028, .033, gunmetal, xCenter, 1.593, z + .019, .008, false);
  }
  return group;
}

function tapMarkers(parent: Group) {
  return origins.map(() => {
    const s = new Group();
    parent.add(s);
    for (const x of [-.146, .146]) box(s, .028, .021, .229, gold, x, 0, 0, .007, false);
    for (const z of [-.103, .103]) box(s, .289, .021, .027, gold, 0, 0, z, .007, false);
    return s;
  });
}

type Mark = { mesh: ReturnType<typeof surface>; write: (key: string, value: string, color?: string) => void };
const readColor = (value: number) => value > 0 ? posColor : value < 0 ? negColor : '#263536';

function lcd(parent: Group, w: number, d: number, x: number, y: number, z: number, prominent = false): Mark {
  const tex = texture(512, 160, () => {});
  const mesh = surface(parent, w, d, x, y, z, tex);
  let previous = '';
  return {
    mesh,
    write(key, value, color = '#263536') {
      const signature = key + value + color;
      if (signature === previous) return;
      previous = signature;
      const ctx = (tex.image as HTMLCanvasElement).getContext('2d')!;
      ctx.fillStyle = '#e7e4d7';
      ctx.fillRect(0, 0, 512, 160);
      ctx.strokeStyle = '#aaa89c';
      ctx.strokeRect(3, 3, 506, 154);
      ctx.textAlign = 'left';
      ctx.fillStyle = '#535d5a';
      ctx.font = `bold ${prominent ? 34 : 29}px Consolas, "Microsoft YaHei", monospace`;
      ctx.fillText(key, 20, prominent ? 40 : 49, 472);
      ctx.fillStyle = color;
      ctx.font = `bold ${prominent ? 83 : 50}px Consolas, "Microsoft YaHei", monospace`;
      ctx.fillText(value, 20, prominent ? 131 : 120, 472);
      tex.needsUpdate = true;
    },
  };
}

function comparator(parent: Group) {
  const fixture = new Group();
  fixture.position.set(xCenter, 0, 7.32);
  parent.add(fixture);
  box(fixture, 9.58, .205, 1.42, dark, 0, .325, 0, .068);
  box(fixture, 9.38, .047, 1.23, bevel, 0, .451, 0, .021);
  for (const z of [-.51, 0, .51]) box(fixture, 8.25, .042, .050, gunmetal, .072, .478, z, .011);
  for (const x of [-4.50, 4.50]) for (const z of [-.46, .46]) bolt(fixture, x, .482, z, .069);
  const parts = runs.map((_, lane) => [-3.03, -.28, 2.69].map((x, kind) => {
    const z = lane ? .31 : -.31;
    const sled = new Group();
    sled.position.set(x, 0, z);
    fixture.add(sled);
    const holder = box(sled, 2.38, .09, .504, kind === 2 ? gold : alloy, 0, .516, 0, .025);
    const text = lcd(sled, 2.22, .446, 0, .567, 0, true);
    return { sled, x, text, holder };
  }));
  return parts;
}

function ruleMap(range: number) {
  return texture(1024, 110, ctx => {
    ctx.fillStyle = '#d1cdbf';
    ctx.fillRect(0, 0, 1024, 110);
    ctx.fillStyle = '#303c3c';
    ctx.strokeStyle = '#384342';
    ctx.font = '29px Consolas, monospace';
    ctx.textAlign = 'center';
    for (let n = -10; n <= 10; n++) {
      const x = 512 + n * 47;
      ctx.beginPath();
      ctx.moveTo(x, 3);
      ctx.lineTo(x, n % 5 === 0 ? 49 : n % 2 === 0 ? 34 : 21);
      ctx.stroke();
      if (n % 5 === 0) {
        const value = n * range / 10;
        ctx.fillText(value > 0 ? `+${value}` : `${value}`, x, 88);
      }
    }
  });
}

function meter(parent: Group, r: number) {
  const z = meterZ[r];
  const width = 5.83;
  box(parent, width, .39, 4.72, dark, meterX, .395, z, .105);
  box(parent, width - .12, .078, 4.59, alloy, meterX, .618, z, .032);
  box(parent, width - .28, .047, 4.39, insert, meterX, .671, z, .022);
  for (const x of [meterX - 2.73, meterX + 2.73]) for (const d of [-1.99, 1.99]) bolt(parent, x, .70, z + d, .073);
  words(parent, meterX, .700, z - 1.83, 4.94, .38, r === 0 ? 'A   ACCUMULATOR' : 'B   ACCUMULATOR', '#eee9d7', '#394344');
  box(parent, 5.40, .075, .91, gunmetal, meterX, .727, z + .21, .026);
  for (const stop of [-1, 1]) box(parent, .075, .23, .86, bevel, meterX + stop * 2.67, .845, z + .21, .026);
  const rule = surface(parent, 5.53, .56, meterX, .704, z + 1.13, ruleMap(grossRange));
  const smallRule = ruleMap(netRange);
  const grossRule = rule.material.map;
  const negative = box(parent, 1, .225, .63, red, meterX, .866, z + .21, .065);
  const positive = box(parent, 1, .225, .63, blue, meterX, .866, z + .21, .065);
  const bias = box(parent, 1, .105, .54, biasMetal, meterX, 1.033, z + .21, .032);
  box(parent, .025, .012, .91, gold, meterX, .771, z + .22, .004, false);
  const positiveRead = lcd(parent, 2.15, .68, meterX + 1.30, .701, z - .87);
  const negativeRead = lcd(parent, 2.15, .68, meterX - 1.30, .701, z - .87);
  const footRead = lcd(parent, 4.24, .465, meterX, .700, z + 1.72);
  return { negative, positive, bias, rule, grossRule, smallRule, positiveRead, negativeRead, footRead };
}

export function createInstrument(mount: HTMLElement, onPick: (i: number) => void, onManual: () => void, selected: number) {
  const renderer = new WebGLRenderer({ alpha: false, antialias: true, powerPreference: 'high-performance' });
  const small = window.matchMedia('(max-width: 760px)');
  renderer.setPixelRatio(Math.min(small.matches ? 1.25 : 1.55, devicePixelRatio || 1));
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.13;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  mount.append(renderer.domElement);
  renderer.domElement.setAttribute('aria-hidden', 'true');

  const scene = new Scene();
  scene.background = new Color('#e4e0d6');
  const groundMesh = new Mesh(new PlaneGeometry(180, 180), neutralWood);
  groundMesh.rotation.x = -Math.PI / 2;
  groundMesh.position.y = ground;
  groundMesh.receiveShadow = true;
  scene.add(groundMesh);
  addContact(scene);
  scene.add(new HemisphereLight('#fff6df', '#bfbdb6', 2.22));
  const key = new DirectionalLight('#fff0d6', 2.35);
  key.position.set(-10, 21, 9);
  key.castShadow = true;
  key.shadow.mapSize.set(small.matches ? 1024 : 2048, small.matches ? 1024 : 2048);
  key.shadow.camera.left = -16;
  key.shadow.camera.right = 16;
  key.shadow.camera.top = 17;
  key.shadow.camera.bottom = -17;
  key.shadow.camera.far = 54;
  key.shadow.normalBias = .028;
  key.shadow.radius = 3;
  key.shadow.intensity = .72;
  scene.add(key);
  const fill = new DirectionalLight('#dde8f5', 1.35);
  fill.position.set(13, 12, -13);
  scene.add(fill);
  const bounce = new DirectionalLight('#f3e4d5', .40);
  bounce.position.set(6, 3, 18);
  scene.add(bounce);

  const apparatus = new Group();
  scene.add(apparatus);
  chassis(apparatus);
  const chips = origins.map((_, i) => tray(apparatus, i));
  const carriage = gantry(apparatus);
  const pins = tapMarkers(apparatus);
  const pockets = comparator(apparatus);
  const meters = rows.map((_, i) => meter(apparatus, i));
  const camera = new OrthographicCamera(-14, 14, 11, -11, .1, 155);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = .14;
  controls.enablePan = false;
  controls.minPolarAngle = .18;
  controls.maxPolarAngle = 1.32;
  controls.minZoom = .63;
  controls.maxZoom = 3.8;
  const direction = new Vector3(.35, .88, .65).normalize();
  const detailDir = new Vector3(.06, .92, .57).normalize();
  const meterDir = new Vector3(.10, .90, .60).normalize();
  const target = new Vector3();
  const desired = new Vector3();
  let zoom = 1;
  let frameZoom = 1;
  let lens: Lens = 'overview';
  let cameraTravel = true;
  let dirty = true;
  let width = 1;
  let height = 1;
  let lastPhase = -1, lastScanned = -1, lastSelection = -1;
  const cast = new Raycaster();
  const mouse = new Vector2();
  let pointer: { id: number; x: number; y: number } | null = null;

  function plan(next: Lens) {
    lens = next;
    if (next === 'overview') {
      target.set(-.27, .0, .32);
      desired.copy(target).addScaledVector(direction, 34);
      zoom = 1;
    } else if (next === 'detail') {
      target.set(xCenter, .45, 7.27);
      desired.copy(target).addScaledVector(detailDir, 31);
      zoom = frameZoom * (small.matches ? 2.00 : 2.50);
    } else {
      target.set(meterX, .52, -.61);
      desired.copy(target).addScaledVector(meterDir, 31);
      zoom = frameZoom * (small.matches ? 1.46 : 1.63);
    }
    cameraTravel = true;
    dirty = true;
  }

  function fit() {
    width = Math.max(1, mount.clientWidth);
    height = Math.max(1, mount.clientHeight);
    const aspect = width / height;
    const visible = Math.max(17.4, 24.5 / aspect);
    frameZoom = Math.min(1.34, visible / 18);
    camera.left = -visible * aspect / 2;
    camera.right = visible * aspect / 2;
    camera.top = visible / 2;
    camera.bottom = -visible / 2;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
    plan(lens);
  }

  fit();
  controls.target.copy(target);
  camera.position.copy(desired);
  controls.update();
  new ResizeObserver(fit).observe(mount);
  controls.addEventListener('change', () => { dirty = true; });
  const canvas = renderer.domElement;
  canvas.addEventListener('webglcontextrestored', () => { dirty = true; });
  function manual() {
    cameraTravel = false;
    onManual();
  }
  canvas.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) { pointer = null; manual(); return; }
    pointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
  });
  canvas.addEventListener('pointermove', event => {
    if (pointer && Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) > 6) {
      pointer = null;
      manual();
    }
  });
  canvas.addEventListener('pointercancel', () => { pointer = null; });
  canvas.addEventListener('wheel', manual, { passive: true });
  canvas.addEventListener('pointerup', event => {
    if (pointer?.id !== event.pointerId) return;
    pointer = null;
    const rect = canvas.getBoundingClientRect();
    mouse.set((event.clientX - rect.left) * 2 / width - 1, 1 - (event.clientY - rect.top) * 2 / height);
    cast.setFromCamera(mouse, camera);
    const found = cast.intersectObjects(chips, false)[0]?.instanceId;
    if (found !== undefined) onPick(found);
  });

  const segment = (mesh: Mesh, from: number, to: number, scale: number) => {
    const length = Math.abs(to - from) * barWidth / scale;
    mesh.visible = length > .00001;
    mesh.scale.x = Math.max(.00001, length);
    mesh.position.x = meterX + (from + to) * .5 * barWidth / scale;
  };

  function update(progress: number, index: number, dt: number, reduced: boolean) {
    const stage = Math.min(4, Math.floor(progress));
    const t = progress - stage;
    const count = clamp(t) * data.width;
    const scanned = Math.floor(count);
    if (stage !== lastPhase || scanned !== lastScanned) {
      let recalculated = false;
      for (let p = 0; p < chips.length; p++) {
        if (p === 0 && lastPhase !== -1) continue;
        if (stage >= 3 && lastPhase >= 3) continue;
        for (let i = 0; i < data.width; i++) {
          const raw = p === 0 ? data.weights[i] : runs[p - 1].inputs[i];
          const transformed = p !== 0 && (stage > 1 || stage === 1 && i < scanned);
          const value = transformed ? rows[p - 1].products[i] : raw;
          const scale = transformed ? maxProduct : p === 0 ? weightMax : inputMax;
          const reducedTile = p === 0 ? 0 : stage > 2 ? 1 : stage === 2 ? clamp((count - i) / COLS) : 0;
          setTile(chips[p], p, i, value, scale, false, reducedTile);
        }
        chips[p].instanceMatrix.needsUpdate = true;
        chips[p].instanceColor!.needsUpdate = true;
        chips[p].computeBoundingSphere();
        recalculated = true;
      }
      lastPhase = stage;
      lastScanned = scanned;
      dirty ||= recalculated;
    }
    const row = stage === 1 || stage === 2 ? Math.min(ROWS - 1, count / COLS) : Math.floor(index / COLS);
    const carriageZ = (row - (ROWS - 1) / 2) * dz + dz * .55;
    if (Math.abs(carriage.position.z - carriageZ) > .0002) {
      carriage.position.z = carriageZ;
      dirty = true;
    }
    if (index !== lastSelection || dirty) {
      pins.forEach((pin, p) => {
        const transformed = p > 0 && (stage >= 2 || stage === 1 && index < scanned);
        const value = transformed ? rows[p - 1].products[index] : p === 0 ? data.weights[index] : runs[p - 1].inputs[index];
        const cap = gain(value, transformed ? maxProduct : p === 0 ? weightMax : inputMax);
        const fold = p === 0 ? 0 : stage >= 3 ? 1 : stage === 2 ? clamp((count - index) / COLS) : 0;
        pin.position.set(latticeX(index), top + .112 + cap * .79 * (1 - fold * .94), latticeZ(p, index));
      });
      dirty = true;
    }
    const squeeze = stage === 0 ? smooth(t) : stage === 1 ? 1 - .45 * smooth(t) : .24;
    pockets.forEach((shelves, r) => {
      const values = [data.weights[index], runs[r].inputs[index], rows[r].products[index]];
      shelves.forEach(({ sled, x, holder, text }, kind) => {
        sled.position.x = x + (kind === 0 ? .2 : kind === 1 ? -.16 : -.2) * squeeze;
        holder.material = kind === 2 && stage > 0 ? values[kind] > 0 ? blue : values[kind] < 0 ? red : alloy : kind === 2 ? gold : alloy;
        const amount = kind === 2 && stage === 0 ? '待相乘' : numberText(values[kind], true);
        const labels = [`w ${index + 1} · 共用`, `${r ? 'B' : 'A'} ${index + 1} · 输入`, `${r ? 'B' : 'A'} ${index + 1} · 乘积`];
        text.write(labels[kind], amount, kind === 2 && stage === 0 ? readColor(0) : readColor(values[kind]));
      });
    });
    meters.forEach(({ negative, positive, bias, rule, grossRule, smallRule, negativeRead, positiveRead, footRead }, r) => {
      const rowData = rows[r];
      const sums = stage === 2 ? partial(rowData, scanned) : stage === 3 ? cancel(rowData, t) : stage === 4 ? cancel(rowData, 1) : { positive: 0, negative: 0 };
      const range = stage === 4 ? netRange : grossRange;
      const net = rowData.sum + data.bias * smooth(t);
      segment(negative, 0, stage === 4 ? Math.min(net, 0) : sums.negative, range);
      segment(positive, 0, stage === 4 ? Math.max(net, 0) : sums.positive, range);
      segment(bias, rowData.sum, stage === 4 ? net : rowData.sum, range);
      rule.material.map = stage === 4 ? smallRule : grossRule;
      const leftValue = stage === 4 ? rowData.sum : sums.negative;
      const rightValue = stage === 4 ? net : sums.positive;
      negativeRead.write(stage === 4 ? '偏置前 · Σ' : '负侧 · Σ−', stage < 2 ? '—' : numberText(leftValue, true), readColor(leftValue));
      positiveRead.write(stage === 4 ? '原始分数 · s' : '正侧 · Σ+', stage < 2 ? '—' : numberText(rightValue, true), readColor(rightValue));
      footRead.write(stage === 4 ? 'b · 共用偏置' : stage === 3 ? '两侧各移除' : 'SIGNED SUM', stage < 2 ? '等待归约' : numberText(stage === 4 ? data.bias * smooth(t) : stage === 3 ? cancel(rowData, t).removed : sums.positive + sums.negative, true));
    });
    if (cameraTravel) {
      const blend = reduced ? 1 : 1 - Math.exp(-9 * dt);
      camera.position.lerp(desired, blend);
      controls.target.lerp(target, blend);
      camera.zoom = lerp(camera.zoom, zoom, blend);
      camera.updateProjectionMatrix();
      dirty = true;
      if (camera.position.distanceToSquared(desired) + controls.target.distanceToSquared(target) + Math.abs(camera.zoom - zoom) < .00004) cameraTravel = false;
    }
    if (controls.update() || dirty || progress !== previousProgress) renderer.render(scene, camera);
    dirty = false;
    previousProgress = progress;
    lastSelection = index;
  }

  let previousProgress = 0;
  update(0, selected, 1, true);
  return { update, lens: plan };
}
