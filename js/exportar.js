// Crea los archivos finales (PDF, JPG, PNG, TIFF) en el teléfono, sin internet.
import { blobALienzo, reducir, liberar, lienzoABlob, nuevoLienzo, LADO_MAX } from './imagen.js';
import { intacta, ladoDe, LADO_PDF, medidaPropia, unirPdf } from './pdf.js';

export const CALIDADES = {
  alta: { nombre: 'Alta', max: LADO_MAX, jpg: 0.9 },
  media: { nombre: 'Media', max: 2200, jpg: 0.75 },
  ligera: { nombre: 'Ligera', max: 1650, jpg: 0.6 },
  minima: { nombre: 'Mínima', max: 1240, jpg: 0.5 },
};
// Medidas en puntos (72 por pulgada)
export const HOJAS = {
  carta: { nombre: 'Carta', w: 612, h: 792 },
  oficio: { nombre: 'Oficio (21.6 × 34 cm)', w: 612, h: 963.8 },
  legal: { nombre: 'Legal (21.6 × 35.6 cm)', w: 612, h: 1008 },
  a4: { nombre: 'A4', w: 595.3, h: 841.9 },
  ajustada: { nombre: 'Ajustada al documento', w: 0, h: 0 },
};

const txt = new TextEncoder();
const hayCompresion = () => typeof CompressionStream !== 'undefined';

async function comprimir(bytes) {
  const s = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

/** 1 bit por pixel; 1 = blanco */
function aBits(c) {
  const { width: w, height: h } = c;
  const d = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  const fila = (w + 7) >> 3; const b = new Uint8Array(fila * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (d[(y * w + x) * 4 + 1] > 127) b[y * fila + (x >> 3)] |= 128 >> (x & 7);
  return b;
}

async function lienzoDe(pag, cal) {
  const c = await blobALienzo(new Blob([pag.resultado], { type: pag.tipo }), pag.pt ? LADO_PDF : undefined);
  const r = reducir(c, pag.pt ? ladoDe(cal.max, c.width, c.height) : cal.max);
  if (r !== c) liberar(c);
  return r;
}

const hexUtf16 = (s) => {
  let r = 'FEFF';
  for (let i = 0; i < s.length; i++) r += s.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase();
  return `<${r}>`;
};

/** Una hoja como imagen comprimida para PDF: { w, h, datos, cab } */
async function codificar(pag, calidad) {
  const cal = CALIDADES[calidad]; let w; let h; let datos; let cab;
  if (pag.tipo === 'image/jpeg' && calidad === 'alta') {
    w = pag.ancho; h = pag.alto; datos = new Uint8Array(pag.resultado); // sin volver a comprimir
    cab = '/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode';
  } else {
    const bn = pag.filtro === 'bn' && hayCompresion();
    const c = await lienzoDe(pag, bn ? CALIDADES.alta : cal); w = c.width; h = c.height;
    if (bn) {
      datos = await comprimir(aBits(c)); cab = '/ColorSpace/DeviceGray/BitsPerComponent 1/Filter/FlateDecode';
    } else {
      datos = new Uint8Array(await (await lienzoABlob(c, 'image/jpeg', cal.jpg)).arrayBuffer());
      cab = '/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode';
    }
    liberar(c);
  }
  return { w, h, datos, cab };
}

async function crearPdf(paginas, op, avance) {
  const hoja = HOJAS[op.hoja];
  const partes = []; let pos = 0; const xref = [];
  const poner = (b) => { const u = typeof b === 'string' ? txt.encode(b) : b; partes.push(u); pos += u.length; };
  const objeto = (n, cab, flujo) => {
    xref[n] = pos;
    if (flujo) { poner(`${n} 0 obj\n<<${cab}/Length ${flujo.length}>>\nstream\n`); poner(flujo); poner('\nendstream\nendobj\n'); }
    else poner(`${n} 0 obj\n${cab}\nendobj\n`);
  };
  poner('%PDF-1.4\n'); poner(new Uint8Array([37, 226, 227, 207, 211, 10]));
  const ids = [];
  for (let i = 0; i < paginas.length; i++) {
    avance(i + 1, paginas.length);
    const pag = paginas[i]; const nP = 4 + i * 3; const nC = nP + 1; const nI = nP + 2;
    const { w, h, datos, cab } = pag.codificada || await codificar(pag, op.calidad);
    let pw; let ph; const propia = medidaPropia(pag); // las hojas que vienen de un PDF conservan su tamaño
    if (propia) [pw, ph] = propia;
    else if (hoja.w) { pw = hoja.w; ph = hoja.h; if (w > h) [pw, ph] = [ph, pw]; } else { const k = 792 / Math.max(w, h); pw = w * k; ph = h * k; }
    // Si la proporción es casi la de la hoja, la llena; si no, la centra con márgenes
    let iw = pw; let ih = ph; const dif = (w / h) / (pw / ph);
    if (dif > 1.08) ih = pw * h / w; else if (dif < 1 / 1.08) iw = ph * w / h;
    const n = (v) => v.toFixed(2);
    objeto(nP, `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${n(pw)} ${n(ph)}]/Resources<</XObject<</I ${nI} 0 R>>>>/Contents ${nC} 0 R>>`);
    objeto(nC, '', txt.encode(`q ${n(iw)} 0 0 ${n(ih)} ${n((pw - iw) / 2)} ${n((ph - ih) / 2)} cm /I Do Q`));
    objeto(nI, `/Type/XObject/Subtype/Image/Width ${w}/Height ${h}${cab}`, datos);
    ids.push(`${nP} 0 R`);
  }
  objeto(1, '<</Type/Catalog/Pages 2 0 R>>');
  objeto(2, `<</Type/Pages/Count ${ids.length}/Kids[${ids.join(' ')}]>>`);
  objeto(3, `<</Title ${hexUtf16(op.nombre)}/Producer(Escaner)>>`);
  const inicio = pos; const total = xref.length;
  let t = `xref\n0 ${total}\n0000000000 65535 f \n`;
  for (let i = 1; i < total; i++) t += `${String(xref[i]).padStart(10, '0')} 00000 n \n`;
  poner(`${t}trailer\n<</Size ${total}/Root 1 0 R/Info 3 0 R>>\nstartxref\n${inicio}\n%%EOF\n`);
  return new Blob(partes, { type: 'application/pdf' });
}

async function crearTiff(paginas, op, avance) {
  const cal = CALIDADES[op.calidad]; const partes = [];
  const cab = new DataView(new ArrayBuffer(8));
  cab.setUint16(0, 0x4949, true); cab.setUint16(2, 42, true);
  partes.push(cab.buffer); let pos = 8; let enlace = { v: cab, o: 4 };
  for (let i = 0; i < paginas.length; i++) {
    avance(i + 1, paginas.length);
    const bn = paginas[i].filtro === 'bn';
    const c = await lienzoDe(paginas[i], bn ? CALIDADES.alta : cal); const w = c.width; const h = c.height;
    let datos;
    if (bn) datos = aBits(c);
    else {
      const d = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
      datos = new Uint8Array(w * h * 3);
      for (let a = 0, b = 0; a < d.length; a += 4) { datos[b++] = d[a]; datos[b++] = d[a + 1]; datos[b++] = d[a + 2]; }
    }
    liberar(c);
    const z = hayCompresion(); if (z) datos = await comprimir(datos);
    if (datos.length & 1) { const p = new Uint8Array(datos.length + 1); p.set(datos); datos = p; }
    const base = pos; partes.push(datos); pos += datos.length;
    const n = 13; const v = new DataView(new ArrayBuffer(2 + n * 12 + 4 + 6 + 16));
    const bits = pos + 2 + n * 12 + 4; const res = bits + 6;
    v.setUint16(0, n, true); let k = 2;
    const campo = (et, tipo, cuenta, valor) => {
      v.setUint16(k, et, true); v.setUint16(k + 2, tipo, true); v.setUint32(k + 4, cuenta, true);
      if (tipo === 3 && cuenta === 1) v.setUint16(k + 8, valor, true); else v.setUint32(k + 8, valor, true);
      k += 12;
    };
    const ppp = Math.round(Math.max(w, h) / 11);
    campo(256, 4, 1, w); campo(257, 4, 1, h);
    if (bn) campo(258, 3, 1, 1); else campo(258, 3, 3, bits);
    campo(259, 3, 1, z ? 8 : 1); campo(262, 3, 1, bn ? 1 : 2);
    campo(273, 4, 1, base); campo(277, 3, 1, bn ? 1 : 3); campo(278, 4, 1, h); campo(279, 4, 1, datos.length);
    campo(282, 5, 1, res); campo(283, 5, 1, res + 8); campo(284, 3, 1, 1); campo(296, 3, 1, 2);
    const b0 = bits - pos;
    for (let j = 0; j < 3; j++) v.setUint16(b0 + j * 2, 8, true);
    for (let j = 0; j < 2; j++) { v.setUint32(b0 + 6 + j * 8, ppp, true); v.setUint32(b0 + 10 + j * 8, 1, true); }
    enlace.v.setUint32(enlace.o, pos, true); enlace = { v, o: k };
    partes.push(v.buffer); pos += v.byteLength;
  }
  return new Blob(partes, { type: 'image/tiff' });
}

/** op: { calidad, hoja, nombre, bytesDe, abiertos }. Devuelve { blob, iguales, muestra }. */
export async function armarPdf(paginas, op, avance = () => {}) {
  if (paginas.some(intacta)) return unirPdf(paginas, op, (p) => codificar(p, op.calidad), (l) => crearPdf(l, op, () => {}), avance);
  const listas = [];
  for (let i = 0; i < paginas.length; i++) { avance(i + 1, paginas.length); listas.push({ ...paginas[i], codificada: await codificar(paginas[i], op.calidad) }); }
  return { blob: await crearPdf(listas, op, () => {}), iguales: 0, muestra: listas[0]?.codificada || null };
}

export function nombreSeguro(s) {
  return (s || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/\s+/g, ' ').trim().replace(/^\.+|\.+$/g, '').slice(0, 120) || 'Escaneo';
}

/** op: { formato, calidad, hoja, nombre }. Devuelve una lista de File. */
export async function crearArchivos(paginas, op, avance = () => {}) {
  const nombre = nombreSeguro(op.nombre);
  if (op.formato === 'pdf') return [new File([(await armarPdf(paginas, { ...op, nombre }, avance)).blob], `${nombre}.pdf`, { type: 'application/pdf' })];
  if (op.formato === 'tiff') return [new File([await crearTiff(paginas, op, avance)], `${nombre}.tiff`, { type: 'image/tiff' })];
  const jpg = op.formato === 'jpg'; const cal = CALIDADES[op.calidad]; const lista = [];
  for (let i = 0; i < paginas.length; i++) {
    avance(i + 1, paginas.length);
    const pag = paginas[i]; let b;
    if (op.calidad === 'alta' && pag.tipo === (jpg ? 'image/jpeg' : 'image/png')) b = new Blob([pag.resultado], { type: pag.tipo });
    else {
      let c = await lienzoDe(pag, cal);
      if (!c.width) c = nuevoLienzo(1, 1);
      b = await lienzoABlob(c, jpg ? 'image/jpeg' : 'image/png', cal.jpg); liberar(c);
    }
    const num = paginas.length > 1 ? `_${String(i + 1).padStart(2, '0')}` : '';
    lista.push(new File([b], `${nombre}${num}.${jpg ? 'jpg' : 'png'}`, { type: b.type }));
  }
  return lista;
}
