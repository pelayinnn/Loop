// 3D-Rennrad mit Fahrer als MapLibre-Custom-Layer (three.js).
// Modell in Metern: x = rechts, y = vorne, z = oben.

const C = {
  frame: 0xff6b1a, frameDark: 0x1d1f24, tire: 0x111111, rim: 0x2a2d33, metal: 0xb8bcc4,
  jersey: 0x1f4e9c, jerseySide: 0xffffff, shorts: 0x101114, skin: 0xe0ab84, helmet: 0xf4f4f4, shoe: 0xffffff,
};

const R_WHEEL = 0.34;
const REAR = [0, -0.5, R_WHEEL];
const FRONT = [0, 0.5, R_WHEEL];
const BB = [0, -0.08, 0.27];
const SEAT = [0, -0.22, 0.79];
const HEAD_TOP = [0, 0.36, 0.8];
const HEAD_BOT = [0, 0.4, 0.66];
const CRANK = 0.17;
const THIGH = 0.44;
const SHIN = 0.45;

export function createBikeLayer(THREE, { scale = 1 } = {}) {
  const v = (a) => new THREE.Vector3(a[0], a[1], a[2]);
  const UP = new THREE.Vector3(0, 1, 0);
  const mats = {};
  const mat = (c, opts = {}) => (mats[c] ||= new THREE.MeshStandardMaterial({ color: c, roughness: 0.55, metalness: 0.15, ...opts }));
  const unitCyl = new THREE.CylinderGeometry(1, 1, 1, 12);

  /** Zylinder von a nach b (Radius r), für feste und bewegte Teile */
  function tube(parent, a, b, r, color) {
    const m = new THREE.Mesh(unitCyl, mat(color));
    m.userData.r = r;
    setTube(m, a, b);
    parent.add(m);
    return m;
  }
  function setTube(m, a, b) {
    const A = a.isVector3 ? a : v(a); const B = b.isVector3 ? b : v(b);
    const d = B.clone().sub(A); const len = d.length() || 1e-6;
    m.position.copy(A).addScaledVector(d, 0.5);
    m.quaternion.setFromUnitVectors(UP, d.divideScalar(len));
    m.scale.set(m.userData.r, len, m.userData.r);
  }
  function ball(parent, p, r, color, sx = 1, sy = 1, sz = 1) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(r, 20, 14), mat(color));
    m.position.copy(v(p)); m.scale.set(sx, sy, sz);
    parent.add(m);
    return m;
  }

  // ---------------------------------------------------------------- Rad
  const bike = new THREE.Group();
  function wheel(center) {
    const g = new THREE.Group();
    g.position.copy(v(center));
    const spin = new THREE.Group();
    g.add(spin);
    const tire = new THREE.Mesh(new THREE.TorusGeometry(R_WHEEL - 0.014, 0.014, 10, 48), mat(C.tire, { roughness: 0.9 }));
    const rim = new THREE.Mesh(new THREE.TorusGeometry(R_WHEEL - 0.05, 0.026, 8, 48), mat(C.rim, { metalness: 0.5, roughness: 0.35 }));
    for (const t of [tire, rim]) { t.rotation.y = Math.PI / 2; spin.add(t); }
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      tube(spin, [i % 2 ? 0.012 : -0.012, 0, 0], [0, Math.cos(a) * (R_WHEEL - 0.07), Math.sin(a) * (R_WHEEL - 0.07)], 0.0025, C.metal);
    }
    const hub = new THREE.Mesh(unitCyl, mat(C.metal, { metalness: 0.7 }));
    hub.scale.set(0.022, 0.1, 0.022); hub.rotation.z = Math.PI / 2;
    spin.add(hub);
    bike.add(g);
    return spin;
  }
  const rearSpin = wheel(REAR);
  const frontSpin = wheel(FRONT);

  // Rahmen
  const F = C.frame;
  tube(bike, BB, SEAT, 0.022, F); // Sattelrohr
  tube(bike, SEAT, HEAD_TOP, 0.019, F); // Oberrohr
  tube(bike, BB, HEAD_BOT, 0.027, F); // Unterrohr
  tube(bike, HEAD_BOT, HEAD_TOP, 0.026, F); // Steuerrohr
  for (const x of [-0.06, 0.06]) {
    tube(bike, BB, [x, REAR[1], REAR[2]], 0.012, F); // Kettenstreben
    tube(bike, [0, SEAT[1] + 0.01, SEAT[2] - 0.04], [x, REAR[1], REAR[2]], 0.011, F); // Sitzstreben
    tube(bike, HEAD_BOT, [x * 0.8, FRONT[1], FRONT[2]], 0.013, C.frameDark); // Gabel
  }
  // Sattelstütze, Sattel
  const saddleBase = [0, SEAT[1] - 0.03, SEAT[2] + 0.1];
  tube(bike, SEAT, saddleBase, 0.013, C.frameDark);
  ball(bike, [0, saddleBase[1] + 0.02, saddleBase[2] + 0.02], 0.07, C.frameDark, 0.55, 1.7, 0.3);
  // Vorbau, Lenker (Rennlenker)
  const stemEnd = [0, HEAD_TOP[1] + 0.1, HEAD_TOP[2] + 0.04];
  tube(bike, [0, HEAD_TOP[1], HEAD_TOP[2] + 0.03], stemEnd, 0.014, C.frameDark);
  tube(bike, [-0.21, stemEnd[1], stemEnd[2]], [0.21, stemEnd[1], stemEnd[2]], 0.012, C.frameDark);
  for (const x of [-0.21, 0.21]) {
    const hood = [x, stemEnd[1] + 0.07, stemEnd[2] + 0.01];
    tube(bike, [x, stemEnd[1], stemEnd[2]], hood, 0.012, C.frameDark);
    tube(bike, hood, [x, stemEnd[1] + 0.09, stemEnd[2] - 0.1], 0.012, C.frameDark);
    tube(bike, [x, stemEnd[1] + 0.09, stemEnd[2] - 0.1], [x, stemEnd[1] + 0.01, stemEnd[2] - 0.13], 0.012, C.frameDark);
  }
  // Kettenblatt
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.1, 0.008, 6, 32), mat(C.metal, { metalness: 0.8, roughness: 0.3 }));
  ring.rotation.y = Math.PI / 2; ring.position.set(0.07, BB[1], BB[2]);
  bike.add(ring);
  tube(bike, [0.07, BB[1], BB[2]], [0.06, REAR[1], REAR[2] + 0.04], 0.004, C.frameDark); // Kette oben
  tube(bike, [0.07, BB[1], BB[2] - 0.1], [0.06, REAR[1], REAR[2] - 0.04], 0.004, C.frameDark); // Kette unten

  // Kurbeln und Pedale (bewegt)
  const crankR = tube(bike, BB, BB, 0.011, C.metal);
  const crankL = tube(bike, BB, BB, 0.011, C.metal);
  const pedalR = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.07, 0.015), mat(C.frameDark));
  const pedalL = pedalR.clone();
  bike.add(pedalR, pedalL);

  // ---------------------------------------------------------------- Fahrer
  const rider = new THREE.Group();
  bike.add(rider);
  const hip = [0, SEAT[1] - 0.02, SEAT[2] + 0.17];
  const shoulder = [0, HEAD_TOP[1] - 0.06, SEAT[2] + 0.53];
  // Oberkörper: Becken, Rumpf, Schultern
  ball(rider, hip, 0.13, C.shorts, 1.15, 1, 0.75);
  const torso = tube(rider, hip, shoulder, 0.13, C.jersey);
  torso.scale.x *= 1.05;
  tube(rider, [-0.17, shoulder[1], shoulder[2]], [0.17, shoulder[1], shoulder[2]], 0.065, C.jersey);
  ball(rider, [0, (hip[1] + shoulder[1]) / 2, (hip[2] + shoulder[2]) / 2 + 0.11], 0.05, C.jerseySide, 1.6, 2.2, 0.3); // Startnummer-Fleck
  // Kopf mit Helm
  const neck = [0, shoulder[1] + 0.07, shoulder[2] + 0.07];
  tube(rider, shoulder, neck, 0.05, C.skin);
  const headC = [0, neck[1] + 0.06, neck[2] + 0.09];
  ball(rider, headC, 0.095, C.skin);
  ball(rider, [0, headC[1] - 0.02, headC[2] + 0.035], 0.12, C.helmet, 0.95, 1.25, 0.8);
  ball(rider, [0, headC[1] + 0.07, headC[2] + 0.0], 0.05, 0x111111, 1.7, 0.5, 0.45); // Brille
  // Arme zu den Griffen
  for (const s of [-1, 1]) {
    const sh = [0.18 * s, shoulder[1], shoulder[2]];
    const hand = [0.2 * s, stemEnd[1] + 0.07, stemEnd[2] + 0.02];
    const elbow = [0.21 * s, (sh[1] + hand[1]) / 2 - 0.02, (sh[2] + hand[2]) / 2 - 0.05];
    tube(rider, sh, elbow, 0.045, C.jersey);
    tube(rider, elbow, hand, 0.036, C.skin);
    ball(rider, hand, 0.04, 0x222222);
  }
  // Beine (bewegt)
  const legs = [-1, 1].map((s) => ({
    s,
    hip: v([0.1 * s, hip[1], hip[2] - 0.03]),
    thigh: tube(rider, [0, 0, 0], [0, 0, 1], 0.065, C.shorts),
    knee: ball(rider, [0, 0, 0], 0.052, C.skin),
    shin: tube(rider, [0, 0, 0], [0, 0, 1], 0.045, C.skin),
    shoe: new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.26, 0.07), mat(C.shoe)),
  }));
  legs.forEach((l) => rider.add(l.shoe));

  function pose(theta) {
    for (const [crank, pedal, side, ang] of [[crankR, pedalR, 1, theta], [crankL, pedalL, -1, theta + Math.PI]]) {
      const x = 0.09 * side;
      const p = v([x, BB[1] + Math.sin(ang) * CRANK, BB[2] + Math.cos(ang) * CRANK]);
      setTube(crank, v([x * 0.8, BB[1], BB[2]]), p);
      pedal.position.copy(p).add(v([0.03 * side, 0, 0]));
      const leg = legs.find((l) => l.s === side);
      const foot = p.clone().add(v([0, 0, 0.04]));
      // Knie: Zwei-Gelenk-Kette in der Seitenebene, Knie zeigt nach vorne
      const d = foot.clone().sub(leg.hip);
      const len = Math.min(d.length(), THIGH + SHIN - 1e-3);
      const a = Math.acos((THIGH * THIGH + len * len - SHIN * SHIN) / (2 * THIGH * len));
      const base = Math.atan2(d.z, d.y);
      const knee = leg.hip.clone().add(v([0, Math.cos(base + a) * THIGH, Math.sin(base + a) * THIGH]));
      setTube(leg.thigh, leg.hip, knee);
      leg.knee.position.copy(knee);
      setTube(leg.shin, knee, foot);
      leg.shoe.position.copy(foot).add(v([0, 0.05, 0.01]));
    }
  }
  pose(0);

  const root = new THREE.Group();
  root.add(bike);
  root.scale.setScalar(scale);

  // ---------------------------------------------------------------- Layer
  const st = { lngLat: null, bearing: 0, grade: 0, speed: 0, cadence: 0, crank: 0, wheel: 0, last: performance.now() };
  let map; let renderer; let scene; let camera; let shadow;

  const layer = {
    id: 'bike3d',
    type: 'custom',
    renderingMode: '3d',
    onAdd(m, gl) {
      map = m;
      camera = new THREE.PerspectiveCamera();
      scene = new THREE.Scene();
      scene.add(new THREE.HemisphereLight(0xdfe9f3, 0x55603d, 1.6));
      const sun = new THREE.DirectionalLight(0xffffff, 2.2);
      sun.position.set(-0.6, -0.8, 1.4);
      scene.add(sun);
      // weicher Schatten als dunkle Scheibe auf der Straße
      shadow = new THREE.Mesh(new THREE.CircleGeometry(1, 24), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.22, depthWrite: false }));
      shadow.scale.set(0.22 * scale, 0.95 * scale, 1); shadow.position.z = 0.02 * scale;
      scene.add(shadow);
      scene.add(root);
      renderer = new THREE.WebGLRenderer({ canvas: m.getCanvas(), context: gl, antialias: true });
      renderer.autoClear = false;
    },
    render(gl, args) {
      if (!st.lngLat) return;
      const now = performance.now();
      const dt = Math.min(0.1, (now - st.last) / 1000);
      st.last = now;
      st.crank += (st.cadence / 60) * 2 * Math.PI * dt;
      st.wheel += (st.speed / R_WHEEL) * dt;
      pose(st.crank);
      rearSpin.rotation.x = st.wheel; frontSpin.rotation.x = st.wheel;
      root.rotation.x = Math.atan(st.grade / 100);

      const alt = map.queryTerrainElevation(st.lngLat) || 0;
      const mc = window.maplibregl.MercatorCoordinate.fromLngLat(st.lngLat, alt);
      const s = mc.meterInMercatorCoordinateUnits();
      const model = new THREE.Matrix4().makeTranslation(mc.x, mc.y, mc.z)
        .multiply(new THREE.Matrix4().makeScale(s, -s, s))
        .multiply(new THREE.Matrix4().makeRotationZ((-st.bearing * Math.PI) / 180));
      const proj = new THREE.Matrix4().fromArray(args.defaultProjectionData.mainMatrix);
      camera.projectionMatrix = proj.multiply(model);
      renderer.resetState();
      // Gelände-Tiefe verwerfen: Das DEM ist grob, sonst versinkt das Rad im Hang
      renderer.clearDepth();
      renderer.render(scene, camera);
      if (st.speed > 0 || st.cadence > 0) map.triggerRepaint();
    },
  };

  return {
    layer,
    /** Position und Bewegung setzen */
    update(o) { Object.assign(st, o); map?.triggerRepaint(); },
    hide() { st.lngLat = null; map?.triggerRepaint(); },
    /** Größe ändern (1 = echte Größe) */
    setScale(sc) {
      if (Math.abs(sc - scale) < 0.01) return;
      scale = sc; root.scale.setScalar(sc);
      if (shadow) { shadow.scale.set(0.22 * sc, 0.95 * sc, 1); shadow.position.z = 0.02 * sc; }
    },
  };
}
