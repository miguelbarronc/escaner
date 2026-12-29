// Tratamiento de imagen: detectar la hoja, enderezarla y limpiarla. Todo ocurre en el teléfono.

export const LADO_MAX = 3000; // iOS limita cada lienzo a unos 16 millones de pixeles

export function nuevoLienzo(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

export function liberar(c) { if (c) { c.width = 0; c.height = 0; } }

export async function blobALienzo(blob, max = LADO_MAX) {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    await new Promise((ok, mal) => {
      img.onload = ok;
      img.onerror = () => mal(new Error('No se pudo abrir la imagen. Prueba con otra foto (JPG, PNG o HEIC).'));
      img.src = url;
    });
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = nuevoLienzo(img.naturalWidth * k, img.naturalHeight * k);
    const x = c.getContext('2d', { willReadFrequently: true });
    x.fillStyle = '#fff';
    x.fillRect(0, 0, c.width, c.height);
    x.imageSmoothingQuality = 'high';
    x.drawImage(img, 0, 0, c.width, c.height);
    return c;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function lienzoABlob(c, tipo, calidad) {
  return new Promise((ok, mal) => c.toBlob((b) => (b ? ok(b) : mal(new Error('El teléfono no pudo crear la imagen (memoria insuficiente).'))), tipo, calidad));
}

export function reducir(c, max) {
  const k = max / Math.max(c.width, c.height);
  if (k >= 1) return c;
  const d = nuevoLienzo(c.width * k, c.height * k);
  const x = d.getContext('2d', { willReadFrequently: true });
  x.imageSmoothingQuality = 'high';
  x.drawImage(c, 0, 0, d.width, d.height);
  return d;
}

// ---------- Detección de la hoja ----------

export const ESQUINAS_COMPLETAS = [[0.03, 0.03], [0.97, 0.03], [0.97, 0.97], [0.03, 0.97]];

function desenfocar(g, w, h) {
  const t = new Float32Array(w * h);
  const s = new Float32Array(w * h);
  const at = (v, m) => (v < 0 ? 0 : v >= m ? m - 1 : v);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const f = y * w;
    t[f + x] = (g[f + at(x - 2, w)] + 4 * g[f + at(x - 1, w)] + 6 * g[f + x] + 4 * g[f + at(x + 1, w)] + g[f + at(x + 2, w)]) / 16;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    s[y * w + x] = (t[at(y - 2, h) * w + x] + 4 * t[at(y - 1, h) * w + x] + 6 * t[y * w + x] + 4 * t[at(y + 1, h) * w + x] + t[at(y + 2, h) * w + x]) / 16;
  }
  return s;
}

// Recta: x·cos + y·sin = rho
function cruce(a, b) {
  const det = a.c * b.s - b.c * a.s;
  if (Math.abs(det) < 0.2) return null;
  return [(a.rho * b.s - b.rho * a.s) / det, (a.c * b.rho - b.c * a.rho) / det];
}

function areaDe(q) {
  let s = 0;
  for (let i = 0; i < 4; i++) { const [a, b] = q[i]; const [c, d] = q[(i + 1) % 4]; s += a * d - c * b; }
  return s / 2;
}

/** Devuelve { esquinas: 4 puntos 0..1 (sup-izq, sup-der, inf-der, inf-izq), segura: bool } */
export function detectarHoja(lienzo) {
  const peq = reducir(lienzo, 480);
  const w = peq.width; const h = peq.height;
  const d = peq.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  if (peq !== lienzo) liberar(peq);
  const noHay = { esquinas: ESQUINAS_COMPLETAS.map((p) => [...p]), segura: false };
  if (w < 40 || h < 40) return noHay;

  let g = new Float32Array(w * h);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = 0.3 * d[j] + 0.59 * d[j + 1] + 0.11 * d[j + 2];
  g = desenfocar(desenfocar(g, w, h), w, h);

  const gx = new Float32Array(w * h); const gy = new Float32Array(w * h); const mag = new Float32Array(w * h);
  const hist = new Uint32Array(256);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    const a = (g[i - w + 1] + 2 * g[i + 1] + g[i + w + 1] - g[i - w - 1] - 2 * g[i - 1] - g[i + w - 1]) / 8;
    const b = (g[i + w - 1] + 2 * g[i + w] + g[i + w + 1] - g[i - w - 1] - 2 * g[i - w] - g[i - w + 1]) / 8;
    gx[i] = a; gy[i] = b; mag[i] = Math.hypot(a, b);
    hist[Math.min(255, Math.round(mag[i] * 4))]++;
  }
  let suma = 0; let umbral = 0;
  for (let v = 255; v >= 0; v--) { suma += hist[v]; if (suma > w * h * 0.14) { umbral = v / 4; break; } }
  umbral = Math.min(8, Math.max(1.5, umbral));

  // Transformada de Hough guiada por la dirección del borde
  const NT = 180; const diag = Math.ceil(Math.hypot(w, h)); const NR = 2 * diag + 1;
  const cos = new Float32Array(NT); const sen = new Float32Array(NT);
  for (let t = 0; t < NT; t++) { cos[t] = Math.cos(t * Math.PI / NT); sen[t] = Math.sin(t * Math.PI / NT); }
  const votos = new Float32Array(NT * NR);
  for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
    const i = y * w + x; const m = mag[i];
    if (m < umbral) continue;
    const px = Math.round(gx[i] / m); const py = Math.round(gy[i] / m);
    if (m < mag[i + px + py * w] || m < mag[i - px - py * w]) continue;
    let t0 = Math.round(Math.atan2(gy[i], gx[i]) * NT / Math.PI);
    const peso = Math.min(m, 12) + 4;
    for (let k = -4; k <= 4; k++) {
      const t = ((t0 + k) % NT + NT) % NT;
      votos[t * NR + Math.round(x * cos[t] + y * sen[t]) + diag] += peso;
    }
  }

  function picos(esVertical) {
    const lista = [];
    for (let t = 0; t < NT; t++) {
      const vertical = t < 45 || t >= 135; // normal horizontal = recta vertical
      if (vertical !== esVertical) continue;
      for (let r = 1; r < NR - 1; r++) {
        const v = votos[t * NR + r] + 0.5 * (votos[t * NR + r - 1] + votos[t * NR + r + 1]);
        if (v > 250) lista.push([v, t, r - diag]);
      }
    }
    lista.sort((a, b) => b[0] - a[0]);
    const el = [];
    for (const [, t, rho] of lista) {
      const cx = w / 2; const cy = h / 2;
      const repetida = el.some((o) => {
        let dt = Math.abs(o.t - t); dt = Math.min(dt, NT - dt);
        if (dt > 7) return false;
        // distancia del centro de la otra recta (punto más cercano al centro de la imagen) a esta
        const e = o.rho - cx * o.c - cy * o.s;
        const qx = cx + e * o.c; const qy = cy + e * o.s;
        return Math.abs(qx * cos[t] + qy * sen[t] - rho) < 7;
      });
      if (!repetida) el.push({ t, rho, c: cos[t], s: sen[t] });
      if (el.length >= 16) break;
    }
    return el;
  }

  // Qué parte del lado coincide con un borde real (positivo: hoja más clara que el fondo)
  function apoyo(p, q, nx, ny) {
    const largo = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const n = Math.max(8, Math.round(largo / 5));
    let pos = 0; let neg = 0;
    for (let k = 1; k < n; k++) {
      const x = p[0] + (q[0] - p[0]) * k / n; const y = p[1] + (q[1] - p[1]) * k / n;
      let mejor = 0;
      for (let o = -2; o <= 2; o++) {
        const xi = Math.round(x + nx * o); const yi = Math.round(y + ny * o);
        if (xi < 1 || yi < 1 || xi >= w - 1 || yi >= h - 1) continue;
        const i = yi * w + xi; const m = mag[i];
        if (m < umbral * 0.7) continue;
        const pr = gx[i] * nx + gy[i] * ny;
        if (Math.abs(pr) > 0.9 * m && Math.abs(pr) > Math.abs(mejor)) mejor = pr;
      }
      if (mejor > 0) pos++; else if (mejor < 0) neg++;
    }
    return (Math.max(pos, 0.75 * neg)) / (n - 1);
  }

  const normales = (q) => q.map((p, i) => {
    const s = q[(i + 1) % 4]; const L = Math.hypot(s[0] - p[0], s[1] - p[1]) || 1;
    return [-(s[1] - p[1]) / L, (s[0] - p[0]) / L]; // hacia adentro, con las esquinas en sentido horario
  });

  function calificar(q) {
    const mx = w * 0.03; const my = h * 0.03;
    for (const [x, y] of q) if (x < -mx || y < -my || x > w + mx || y > h + my) return null;
    const area = areaDe(q) / (w * h);
    if (area < 0.1) return null;
    for (let i = 0; i < 4; i++) {
      const a = q[(i + 3) % 4]; const b = q[i]; const c = q[(i + 1) % 4];
      const ux = a[0] - b[0]; const uy = a[1] - b[1]; const vx = c[0] - b[0]; const vy = c[1] - b[1];
      const co = (ux * vx + uy * vy) / (Math.hypot(ux, uy) * Math.hypot(vx, vy) || 1);
      if (Math.abs(co) > 0.6 || ux * vy - uy * vx > 0) return null;
    }
    const n = normales(q);
    let min = 1; let tot = 0;
    for (let i = 0; i < 4; i++) {
      const s = apoyo(q[i], q[(i + 1) % 4], n[i][0], n[i][1]);
      if (s < 0.25) return null;
      min = Math.min(min, s); tot += s;
    }
    const prom = tot / 4;
    return { nota: (0.5 * min + 0.5 * prom) * (0.45 + Math.sqrt(area)), prom, min };
  }

  const H = picos(false); const V = picos(true);
  const enY = (l) => (l.rho - (w / 2) * l.c) / l.s;
  const enX = (l) => (l.rho - (h / 2) * l.s) / l.c;
  H.sort((a, b) => enY(a) - enY(b)); V.sort((a, b) => enX(a) - enX(b));
  let mejor = null;
  for (let a = 0; a < H.length; a++) for (let b = a + 1; b < H.length; b++) {
    if (enY(H[b]) - enY(H[a]) < h * 0.18) continue;
    for (let c = 0; c < V.length; c++) for (let e = c + 1; e < V.length; e++) {
      if (enX(V[e]) - enX(V[c]) < w * 0.18) continue;
      const q = [cruce(H[a], V[c]), cruce(H[a], V[e]), cruce(H[b], V[e]), cruce(H[b], V[c])];
      if (q.some((p) => !p)) continue;
      const r = calificar(q);
      if (r && (!mejor || r.nota > mejor.nota)) mejor = { ...r, q };
    }
  }
  if (!mejor || mejor.prom < 0.5) return noHay;

  // Ajuste fino: cada lado se recalcula con los puntos de borde más fuertes
  const n = normales(mejor.q);
  const lados = mejor.q.map((p, i) => {
    const q = mejor.q[(i + 1) % 4]; const [nx, ny] = n[i];
    const pts = [];
    for (let k = 2; k < 58; k++) {
      const x = p[0] + (q[0] - p[0]) * k / 60; const y = p[1] + (q[1] - p[1]) * k / 60;
      let m = umbral; let o0 = null;
      for (let o = -4; o <= 4; o += 0.5) {
        const xi = Math.round(x + nx * o); const yi = Math.round(y + ny * o);
        if (xi < 1 || yi < 1 || xi >= w - 1 || yi >= h - 1) continue;
        const v = Math.abs(gx[yi * w + xi] * nx + gy[yi * w + xi] * ny);
        if (v > m) { m = v; o0 = [xi, yi]; }
      }
      if (o0) pts.push(o0);
    }
    const original = { c: nx, s: ny, rho: p[0] * nx + p[1] * ny };
    if (pts.length < 15) return original;
    let recta = original;
    let usar = pts;
    for (let v = 0; v < 3; v++) {
      const mx = usar.reduce((s, a) => s + a[0], 0) / usar.length; const my = usar.reduce((s, a) => s + a[1], 0) / usar.length;
      let xx = 0; let yy = 0; let xy = 0;
      for (const [x, y] of usar) { xx += (x - mx) ** 2; yy += (y - my) ** 2; xy += (x - mx) * (y - my); }
      const ang = 0.5 * Math.atan2(2 * xy, xx - yy) + Math.PI / 2;
      let c = Math.cos(ang); let s = Math.sin(ang);
      if (c * nx + s * ny < 0) { c = -c; s = -s; }
      if (c * nx + s * ny < 0.98) return original;
      recta = { c, s, rho: mx * c + my * s };
      const cerca = pts.filter(([x, y]) => Math.abs(x * c + y * s - recta.rho) < 1.5);
      if (cerca.length < 12) break;
      usar = cerca;
    }
    return recta;
  });
  let fina = [0, 1, 2, 3].map((i) => cruce(lados[(i + 3) % 4], lados[i]));
  if (fina.some((p, i) => !p || Math.hypot(p[0] - mejor.q[i][0], p[1] - mejor.q[i][1]) > 12)) fina = mejor.q;
  const lim = (v) => Math.min(1, Math.max(0, v));
  return { esquinas: fina.map(([x, y]) => [lim((x + 0.5) / w), lim((y + 0.5) / h)]), segura: true };
}

// ---------- Enderezar ----------

/** Proporción real (ancho/alto) de la hoja según la perspectiva; p en pixeles. */
export function proporcion(p, W, H) {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = p.map(([x, y]) => [x - W / 2, y - H / 2]);
  const sx = x0 - x1 + x2 - x3; const sy = y0 - y1 + y2 - y3;
  const dx1 = x1 - x2; const dx2 = x3 - x2; const dy1 = y1 - y2; const dy2 = y3 - y2;
  const det = dx1 * dy2 - dx2 * dy1 || 1e-9;
  const g = (sx * dy2 - dx2 * sy) / det; const q = (dx1 * sy - sx * dy1) / det;
  const a = x1 - x0 + g * x1; const b = x3 - x0 + q * x3; const d = y1 - y0 + g * y1; const e = y3 - y0 + q * y3;
  const L = Math.max(W, H);
  let f = 0.75 * L; // distancia focal de la cámara principal del iPhone
  if (Math.abs(g) > 0.1 && Math.abs(q) > 0.1) { // perspectiva marcada: se puede medir
    const f2 = -(a * b + d * e) / (g * q);
    if (f2 > (0.5 * L) ** 2 && f2 < (3 * L) ** 2) f = Math.sqrt(f2);
  }
  return Math.hypot(a, d, f * g) / Math.hypot(b, e, f * q);
}

/** Recorta y corrige la perspectiva. giro: 0, 90, 180 o 270 (sentido horario). Devuelve ImageData. */
export function enderezar(lienzo, esquinas, giro = 0) {
  const W = lienzo.width; const H = lienzo.height;
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  let p = esquinas.map(([x, y]) => [x * (W - 1), y * (H - 1)]);
  const completa = esquinas.every(([x, y]) => (x === 0 || x === 1) && (y === 0 || y === 1));
  let w = Math.max(dist(p[0], p[1]), dist(p[3], p[2]));
  let h = Math.max(dist(p[0], p[3]), dist(p[1], p[2]));
  if (!completa) {
    const r = proporcion(p, W, H); const medida = w / h;
    if (r > medida * 0.6 && r < medida * 1.6) { if (r > medida) w = h * r; else h = w / r; }
    // Mete las esquinas un 0.3 % para que no asome el fondo
    const cx = (p[0][0] + p[1][0] + p[2][0] + p[3][0]) / 4; const cy = (p[0][1] + p[1][1] + p[2][1] + p[3][1]) / 4;
    p = p.map(([x, y]) => [x + (cx - x) * 0.006, y + (cy - y) * 0.006]);
  }
  const k = Math.min(1, LADO_MAX / Math.max(w, h));
  w = Math.max(16, Math.round(w * k)); h = Math.max(16, Math.round(h * k));

  // Cuadrado unitario -> cuadrilátero
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = p;
  const sx = x0 - x1 + x2 - x3; const sy = y0 - y1 + y2 - y3;
  const dx1 = x1 - x2; const dx2 = x3 - x2; const dy1 = y1 - y2; const dy2 = y3 - y2;
  const det = dx1 * dy2 - dx2 * dy1 || 1e-9;
  const g = (sx * dy2 - dx2 * sy) / det; const q = (dx1 * sy - sx * dy1) / det;
  const a = x1 - x0 + g * x1; const b = x3 - x0 + q * x3;
  const d = y1 - y0 + g * y1; const e = y3 - y0 + q * y3;

  const src = lienzo.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, W, H).data;
  const lado = giro === 90 || giro === 270;
  const sw = lado ? h : w; const sh = lado ? w : h;
  const sal = new ImageData(sw, sh); const o = sal.data;
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    let u; let v;
    if (giro === 90) { u = (y + 0.5) / sh; v = 1 - (x + 0.5) / sw; }
    else if (giro === 180) { u = 1 - (x + 0.5) / sw; v = 1 - (y + 0.5) / sh; }
    else if (giro === 270) { u = 1 - (y + 0.5) / sh; v = (x + 0.5) / sw; }
    else { u = (x + 0.5) / sw; v = (y + 0.5) / sh; }
    const z = 1 / (g * u + q * v + 1);
    let fx = (a * u + b * v + x0) * z; let fy = (d * u + e * v + y0) * z;
    fx = fx < 0 ? 0 : fx > W - 1.001 ? W - 1.001 : fx; fy = fy < 0 ? 0 : fy > H - 1.001 ? H - 1.001 : fy;
    const ix = fx | 0; const iy = fy | 0; const rx = fx - ix; const ry = fy - iy;
    const i = (iy * W + ix) * 4; const j = i + W * 4;
    const m0 = (1 - rx) * (1 - ry); const m1 = rx * (1 - ry); const m2 = (1 - rx) * ry; const m3 = rx * ry;
    const s = (y * sw + x) * 4;
    o[s] = src[i] * m0 + src[i + 4] * m1 + src[j] * m2 + src[j + 4] * m3;
    o[s + 1] = src[i + 1] * m0 + src[i + 5] * m1 + src[j + 1] * m2 + src[j + 5] * m3;
    o[s + 2] = src[i + 2] * m0 + src[i + 6] * m1 + src[j + 2] * m2 + src[j + 6] * m3;
    o[s + 3] = 255;
  }
  return sal;
}

// ---------- Filtros ----------

/** Estima el color del papel por zonas, para quitar sombras. */
function papel(d, w, h) {
  const cel = Math.max(12, Math.round(Math.max(w, h) / 60));
  const gw = Math.ceil(w / cel); const gh = Math.ceil(h / cel);
  let f = new Float32Array(gw * gh * 3); const lum = new Float32Array(gw * gh);
  const hist = new Uint32Array(256);
  for (let cy = 0; cy < gh; cy++) for (let cx = 0; cx < gw; cx++) {
    hist.fill(0); let n = 0;
    const xf = Math.min(w, (cx + 1) * cel); const yf = Math.min(h, (cy + 1) * cel);
    for (let y = cy * cel; y < yf; y += 2) for (let x = cx * cel; x < xf; x += 2) {
      const i = (y * w + x) * 4; hist[(d[i] * 77 + d[i + 1] * 151 + d[i + 2] * 28) >> 8]++; n++;
    }
    let ac = 0; let p = 255;
    for (; p > 0; p--) { ac += hist[p]; if (ac >= n * 0.3) break; }
    let r = 0; let g = 0; let b = 0; let m = 0;
    for (let y = cy * cel; y < yf; y += 2) for (let x = cx * cel; x < xf; x += 2) {
      const i = (y * w + x) * 4;
      if (((d[i] * 77 + d[i + 1] * 151 + d[i + 2] * 28) >> 8) >= p) { r += d[i]; g += d[i + 1]; b += d[i + 2]; m++; }
    }
    const c = cy * gw + cx;
    f[c * 3] = r / m; f[c * 3 + 1] = g / m; f[c * 3 + 2] = b / m; lum[c] = p;
  }
  // Zonas oscuras o de color intenso (fotos, sellos, franjas) no son papel: se rellenan con sus vecinas
  const orden = Float32Array.from(lum).sort();
  const ref = orden[Math.floor(orden.length * 0.75)] || 200;
  const ok = new Uint8Array(gw * gh);
  for (let c = 0; c < ok.length; c++) {
    const mx = Math.max(f[c * 3], f[c * 3 + 1], f[c * 3 + 2], 1); const mn = Math.min(f[c * 3], f[c * 3 + 1], f[c * 3 + 2]);
    ok[c] = lum[c] >= ref * 0.5 && (mx - mn) / mx < 0.38 ? 1 : 0;
  }
  if (ok.some((v) => v)) {
    for (let falta = true, vuelta = 0; falta && vuelta < gw + gh; vuelta++) {
      falta = false; const nuevos = [];
      for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
        const c = y * gw + x; if (ok[c]) continue;
        let r = 0; let g = 0; let b = 0; let n = 0;
        for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
          const xx = x + i; const yy = y + j; if (xx < 0 || yy < 0 || xx >= gw || yy >= gh) continue;
          const v = yy * gw + xx; if (ok[v]) { r += f[v * 3]; g += f[v * 3 + 1]; b += f[v * 3 + 2]; n++; }
        }
        if (n) nuevos.push([c, r / n, g / n, b / n]); else falta = true;
      }
      for (const [c, r, g, b] of nuevos) { f[c * 3] = r; f[c * 3 + 1] = g; f[c * 3 + 2] = b; ok[c] = 1; }
    }
  } else f.fill(ref || 200);
  for (let v = 0; v < 2; v++) {
    const s = new Float32Array(f.length);
    for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) for (let k = 0; k < 3; k++) {
      let t = 0; let n = 0;
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
        const xx = x + i; const yy = y + j; if (xx < 0 || yy < 0 || xx >= gw || yy >= gh) continue;
        t += f[(yy * gw + xx) * 3 + k]; n++;
      }
      s[(y * gw + x) * 3 + k] = t / n;
    }
    f = s;
  }
  return { f, gw, gh, cel };
}

/** filtro: original | color | gris | bn.  tono: -2 (más claro) a 2 (más oscuro). Devuelve ImageData nueva. */
export function filtrar(img, filtro, tono = 0) {
  const w = img.width; const h = img.height; const d = img.data;
  const sal = new ImageData(w, h); const o = sal.data;
  const gama = 1 + 0.3 * tono;
  if (filtro === 'original') {
    const lut = new Uint8ClampedArray(256);
    for (let i = 0; i < 256; i++) lut[i] = 255 * (i / 255) ** Math.max(0.4, gama);
    for (let i = 0; i < d.length; i += 4) { o[i] = lut[d[i]]; o[i + 1] = lut[d[i + 1]]; o[i + 2] = lut[d[i + 2]]; o[i + 3] = 255; }
    return sal;
  }
  const { f, gw, gh, cel } = papel(d, w, h);
  const lut = new Uint8ClampedArray(512); // entrada: 255 = color del papel
  for (let i = 0; i < 512; i++) {
    const r = Math.min(1, Math.max(0, (i / 255 - 0.1) / (0.92 - 0.1)));
    lut[i] = 255 * r ** Math.max(0.4, 1.15 * gama);
  }
  const bn = filtro === 'bn'; const color = filtro === 'color';
  const gris = bn ? new Uint8Array(w * h) : null;
  const fr = new Float32Array(3);
  for (let y = 0; y < h; y++) {
    const ty = Math.min(gh - 1, Math.max(0, (y + 0.5) / cel - 0.5)); const y0 = Math.min(ty | 0, Math.max(0, gh - 2)); const y1 = Math.min(gh - 1, y0 + 1); const ry = ty - y0;
    for (let x = 0; x < w; x++) {
      const tx = Math.min(gw - 1, Math.max(0, (x + 0.5) / cel - 0.5)); const x0 = Math.min(tx | 0, Math.max(0, gw - 2)); const x1 = Math.min(gw - 1, x0 + 1); const rx = tx - x0;
      const a = (y0 * gw + x0) * 3; const b = (y0 * gw + x1) * 3; const c = (y1 * gw + x0) * 3; const e = (y1 * gw + x1) * 3;
      const m0 = (1 - rx) * (1 - ry); const m1 = rx * (1 - ry); const m2 = (1 - rx) * ry; const m3 = rx * ry;
      const i = (y * w + x) * 4;
      for (let k = 0; k < 3; k++) fr[k] = Math.min(511, d[i + k] * 255 / Math.max(20, f[a + k] * m0 + f[b + k] * m1 + f[c + k] * m2 + f[e + k] * m3));
      if (color) { o[i] = lut[fr[0] | 0]; o[i + 1] = lut[fr[1] | 0]; o[i + 2] = lut[fr[2] | 0]; o[i + 3] = 255; } else {
        const l = 0.3 * fr[0] + 0.59 * fr[1] + 0.11 * fr[2];
        if (bn) gris[y * w + x] = l > 255 ? 255 : l;
        else { o[i] = o[i + 1] = o[i + 2] = lut[l | 0]; o[i + 3] = 255; }
      }
    }
  }
  if (!bn) return sal;

  // Umbral local: cada pixel contra el promedio de su alrededor
  const r = Math.max(8, Math.round(Math.max(w, h) / 80));
  const factor = Math.min(0.96, 0.86 + 0.035 * tono);
  const col = new Uint32Array(w);
  const suma = (y, s) => { if (y >= 0 && y < h) for (let x = 0, i = y * w; x < w; x++, i++) col[x] += s * gris[i]; };
  for (let y = 0; y < r; y++) suma(y, 1);
  for (let y = 0; y < h; y++) {
    suma(y + r, 1); suma(y - r - 1, -1);
    const filas = Math.min(h - 1, y + r) - Math.max(0, y - r) + 1;
    let s = 0; let n = 0;
    for (let x = 0; x < Math.min(w, r); x++) { s += col[x]; n++; }
    for (let x = 0; x < w; x++) {
      if (x + r < w) { s += col[x + r]; n++; }
      if (x - r - 1 >= 0) { s -= col[x - r - 1]; n--; }
      const v = gris[y * w + x]; const i = (y * w + x) * 4;
      const negro = v < 85 || v < (s / (n * filas)) * factor;
      o[i] = o[i + 1] = o[i + 2] = negro ? 0 : 255; o[i + 3] = 255;
    }
  }
  return sal;
}

export function imagenALienzo(img) {
  const c = nuevoLienzo(img.width, img.height);
  c.getContext('2d', { willReadFrequently: true }).putImageData(img, 0, 0);
  return c;
}
