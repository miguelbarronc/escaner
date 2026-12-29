// Abre PDF que ya existen y arma el PDF final. Las librerías van dentro de la app: nada sale del teléfono.
import { lienzoABlob, liberar, nuevoLienzo, reducir, LADO_MAX } from './imagen.js';

const RAIZ = new URL('../lib/', import.meta.url).href;
let libs;
/** Las librerías se cargan solo la primera vez que hacen falta, para que la app abra igual de rápido. */
function cargar() {
  libs ??= Promise.all([import('../lib/pdfjs/pdf.min.js'), import('../lib/pdf-lib/pdf-lib.esm.min.js')])
    .then(([lector, editor]) => {
      lector.GlobalWorkerOptions.workerSrc = `${RAIZ}pdfjs/pdf.worker.min.js`;
      return { lector, editor };
    })
    .catch((e) => { libs = null; console.error(e); throw new Error('No se pudo preparar el lector de PDF. Cierra la app, ábrela con internet e inténtalo otra vez.'); });
  return libs;
}

/** Lado mayor permitido: los recibos largos y angostos pueden ser más largos, para que la letra no se encoja. */
export const LADO_PDF = 4096;
export const ladoDe = (max, w, h) => max * Math.max(1, Math.max(w, h) / Math.min(w, h) / 1.42);

const COMPLETA = (e) => e.every(([x, y]) => (x === 0 || x === 1) && (y === 0 || y === 1));
/** La hoja viene de un PDF y no se le ha cambiado nada (girarla sí se puede sin perder calidad). */
export const intacta = (p) => Boolean(p.fuente) && p.filtro === 'original' && !p.tono && COMPLETA(p.esquinas);
/** Tamaño real de la hoja en puntos, ya girada. Si se recortó o es foto, no aplica. */
export function medidaPropia(p) {
  if (!p.pt || !COMPLETA(p.esquinas)) return null;
  return p.giro % 180 ? [p.pt[1], p.pt[0]] : p.pt;
}

// ---------- Leer un PDF ----------
function esPdf(b) {
  const n = Math.min(b.length - 4, 1024);
  for (let i = 0; i < n; i++) if (b[i] === 37 && b[i + 1] === 80 && b[i + 2] === 68 && b[i + 3] === 70) return true;
  return false;
}

/** Detalle (pixeles por punto) de la imagen más fina de la hoja (0 si no se sabe) y los nombres de sus imágenes. */
async function detalle(hoja, OPS) {
  const { fnArray: f, argsArray: a } = await hoja.getOperatorList();
  let m = [1, 0, 0, 1]; const pila = []; let max = 0; const ids = [];
  const por = (t) => { m = [m[0] * t[0] + m[2] * t[1], m[1] * t[0] + m[3] * t[1], m[0] * t[2] + m[2] * t[3], m[1] * t[2] + m[3] * t[3]]; };
  for (let i = 0; i < f.length; i++) {
    if (f[i] === OPS.save) pila.push(m);
    else if (f[i] === OPS.restore) m = pila.pop() || m;
    else if (f[i] === OPS.transform) por(a[i]);
    else if (f[i] === OPS.paintFormXObjectBegin) { pila.push(m); if (a[i]?.[0]) por(a[i][0]); } else if (f[i] === OPS.paintFormXObjectEnd) m = pila.pop() || m;
    else if (f[i] === OPS.paintImageXObject || f[i] === OPS.paintInlineImageXObject || f[i] === OPS.paintImageMaskXObject) {
      const id = typeof a[i]?.[0] === 'string' ? a[i][0] : a[i]?.[0]?.data; if (typeof id === 'string') ids.push(id);
      const w = a[i]?.[1] || a[i]?.[0]?.width; const lado = Math.hypot(m[0], m[1]);
      if (w > 60 && lado > 20) max = Math.max(max, w / lado);
    }
  }
  return { max, ids };
}
/** Si una imagen no se pudo leer, el lector la deja en blanco sin avisar: hay que preguntarle. */
async function faltaImagen(hoja, ids) {
  for (const id of ids) {
    const o = id.startsWith('g_') ? hoja.commonObjs : hoja.objs;
    const v = await Promise.race([new Promise((r) => o.get(id, r)), new Promise((r) => setTimeout(r, 15000, null))]);
    if (!v) return true;
  }
  return false;
}

async function pintar(hoja, OPS, pesoImagenes) {
  const uno = hoja.getViewport({ scale: 1 }); const largo = Math.max(uno.width, uno.height);
  let px = 2200; let incompleta = false;
  if (pesoImagenes) {
    const { max: d, ids } = await detalle(hoja, OPS);
    incompleta = await faltaImagen(hoja, ids);
    if (d && pesoImagenes > 60000) px = Math.min(ladoDe(LADO_MAX, uno.width, uno.height), LADO_PDF, Math.max(1650, Math.round(d * largo)));
  }
  const vista = hoja.getViewport({ scale: px / largo });
  const c = nuevoLienzo(vista.width, vista.height);
  const x = c.getContext('2d', { willReadFrequently: true }); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
  await hoja.render({ canvas: c, canvasContext: x, viewport: vista, background: '#fff' }).promise;
  return { c, pt: [uno.width, uno.height], incompleta };
}

/**
 * Abre un PDF y entrega cada hoja lista para guardarse, una por una, con alHoja(datos, i, total).
 * alEmpezar({ total, bytes, conservable }) puede devolver false para no seguir.
 */
export async function leerPdf(archivo, alEmpezar, alHoja) {
  const { lector, editor } = await cargar();
  const bytes = new Uint8Array(await archivo.arrayBuffer());
  if (!esPdf(bytes)) throw new Error(`«${archivo.name}» no es un PDF o está dañado.`);
  const tarea = lector.getDocument({
    data: bytes.slice(), standardFontDataUrl: `${RAIZ}pdfjs/standard_fonts/`, wasmUrl: `${RAIZ}pdfjs/wasm/`, disableWorkerRendering: true, verbosity: 0,
  });
  try {
    let d;
    try { d = await tarea.promise; } catch (e) {
      if (e?.name === 'PasswordException') throw new Error(`«${archivo.name}» tiene contraseña. Guárdalo sin contraseña y ábrelo otra vez.`);
      console.error(e); throw new Error(`No se pudo abrir «${archivo.name}». Puede estar dañado.`);
    }
    // Si el archivo no se puede editar (por ejemplo, está protegido), sus hojas se usan como imagen
    let origen = null;
    try { origen = await editor.PDFDocument.load(bytes, { updateMetadata: false }); if (origen.getPageCount() !== d.numPages) origen = null; } catch (e) { console.warn(e); origen = null; }
    if (await alEmpezar({ total: d.numPages, bytes: bytes.buffer, conservable: Boolean(origen) }) === false) return;
    for (let i = 0; i < d.numPages; i++) {
      const hoja = await d.getPage(i + 1);
      const peso = origen ? sumar(imagenesDe(origen, i, editor)) : Infinity;
      const { c, pt, incompleta } = await pintar(hoja, lector.OPS, peso);
      if (incompleta && !origen) { liberar(c); throw new Error(`«${archivo.name}» trae una imagen que la app no puede leer en la hoja ${i + 1}.`); }
      const b = await lienzoABlob(c, 'image/jpeg', 0.92); const buf = await b.arrayBuffer();
      const m = reducir(c, 360); const mini = m.toDataURL('image/jpeg', 0.7);
      const datos = { original: buf, resultado: buf, tipo: b.type, ancho: c.width, alto: c.height, pt, indice: i, incompleta, mini };
      if (m !== c) liberar(m); liberar(c); hoja.cleanup();
      await alHoja(datos, i, d.numPages);
    }
  } finally { tarea.destroy().catch(() => {}); }
}

// ---------- Armar el PDF final ----------
const sumar = (mapa) => { let s = 0; for (const v of mapa.values()) s += v; return s; };

/** Imágenes que usa una hoja: Map(referencia → bytes) */
function imagenesDe(pdf, i, ed) {
  const { PDFName, PDFDict, PDFRef, PDFRawStream } = ed; const n = (t) => PDFName.of(t);
  const lista = new Map(); const vistos = new Set(); const cx = pdf.context;
  const recorrer = (rec) => {
    const xo = rec instanceof PDFDict && rec.lookup(n('XObject'));
    if (!(xo instanceof PDFDict)) return;
    for (const [, v] of xo.entries()) {
      if (!(v instanceof PDFRef) || vistos.has(v.tag)) continue;
      vistos.add(v.tag);
      const o = cx.lookup(v); if (!(o instanceof PDFRawStream)) continue;
      if (o.dict.lookup(n('Subtype')) === n('Form')) { recorrer(o.dict.lookup(n('Resources'))); continue; }
      let peso = o.contents.length;
      for (const k of ['SMask', 'Mask']) { const s = o.dict.lookup(n(k)); if (s instanceof PDFRawStream) peso += s.contents.length; }
      lista.set(v.tag, peso);
    }
  };
  try { recorrer(pdf.getPage(i).node.Resources()); } catch (e) { console.warn(e); }
  return lista;
}

const DE_HOJA = ['Type', 'Parent', 'Resources', 'Contents', 'MediaBox', 'CropBox', 'BleedBox', 'TrimBox', 'ArtBox', 'Rotate', 'Annots', 'UserUnit', 'Group'];
/** Quita de la hoja lo que apunta a otras hojas, para que una hoja quitada no se quede escondida en el archivo. */
function aislar(pdf, i, ed) {
  const { PDFName, PDFDict, PDFArray, PDFRawStream, decodePDFRawStream } = ed; const n = (t) => PDFName.of(t);
  const nodo = pdf.getPage(i).node; const cx = pdf.context;
  for (const k of [...nodo.keys()]) if (!DE_HOJA.some((t) => n(t) === k)) nodo.delete(k);
  const an = nodo.lookup(n('Annots'));
  if (an instanceof PDFArray) for (let j = 0; j < an.size(); j++) {
    const a = an.lookup(j); if (!(a instanceof PDFDict)) continue;
    for (const k of ['P', 'Parent', 'Popup', 'IRT', 'Dest', 'AA', 'StructParent']) a.delete(n(k));
    const ac = a.lookup(n('A')); if (ac instanceof PDFDict && ac.lookup(n('S')) !== n('URI')) a.delete(n('A'));
  } else nodo.delete(n('Annots'));
  // Algunos PDF comparten la lista de imágenes entre todas las hojas: se deja solo lo que esta hoja usa
  try {
    const rec = nodo.Resources(); const xo = rec?.lookup(n('XObject'));
    if (!(xo instanceof PDFDict)) return;
    const con = nodo.Contents(); const flujos = con instanceof PDFArray ? con.asArray().map((r) => cx.lookup(r)) : [con];
    let texto = '';
    for (const f of flujos) {
      const b = f instanceof PDFRawStream ? decodePDFRawStream(f).decode() : f.getContents();
      for (let k = 0; k < b.length; k += 32768) texto += String.fromCharCode(...b.subarray(k, k + 32768));
      texto += '\n';
    }
    const usadas = new Set([...texto.matchAll(/\/([^\s/[\]<>(){}%]+)\s*Do(?![A-Za-z])/g)].map((m) => n(m[1])));
    if ([...xo.keys()].every((k) => usadas.has(k))) return;
    const xo2 = cx.obj({}); for (const [k, v] of xo.entries()) if (usadas.has(k)) xo2.set(k, v);
    const rec2 = cx.obj({}); for (const [k, v] of rec.entries()) rec2.set(k, v);
    rec2.set(n('XObject'), xo2); nodo.set(n('Resources'), rec2);
  } catch (e) { console.warn(e); }
}

/**
 * Une hojas de PDF (sin tocarlas) con hojas hechas de imagen.
 * op: { calidad, nombre, bytesDe(idFuente), abiertos: Map }. codificar(p) da la hoja como imagen; hacer(lista) crea un PDF de imágenes.
 */
export async function unirPdf(paginas, op, codificar, hacer, avance) {
  const { editor: ed } = await cargar();
  const abiertos = op.abiertos || new Map(); const van = paginas.filter(intacta);
  for (const id of new Set(van.map((p) => p.fuente))) {
    if (abiertos.has(id)) continue;
    const b = await op.bytesDe(id); if (!b) throw new Error('Falta el PDF original de estas hojas. Vuelve a abrirlo.');
    const pdf = await ed.PDFDocument.load(b, { updateMetadata: false });
    for (const p of van) if (p.fuente === id) aislar(pdf, p.indice, ed);
    abiertos.set(id, pdf);
  }
  // Una hoja solo se convierte en imagen si así pesa menos que las imágenes que ya trae; las de puro texto se quedan nítidas
  const usos = new Map(); const imgs = new Map();
  for (const p of van) {
    const m = imagenesDe(abiertos.get(p.fuente), p.indice, ed); imgs.set(p, m);
    for (const k of m.keys()) usos.set(p.fuente + k, (usos.get(p.fuente + k) || 0) + 1);
  }
  const comoImagen = new Map(); let iguales = 0;
  for (let i = 0; i < paginas.length; i++) {
    avance(i + 1, paginas.length); const p = paginas[i];
    if (intacta(p)) {
      if (op.calidad === 'alta' || p.incompleta) { iguales++; continue; }
      let peso = 0; for (const [k, v] of imgs.get(p)) peso += v / usos.get(p.fuente + k);
      if (peso < 40000 && !op.todo) { iguales++; continue; }
      const c = await codificar(p);
      if (c.datos.length < peso * 0.9 || op.todo) comoImagen.set(p, c); else iguales++;
    } else comoImagen.set(p, await codificar(p));
  }
  const sal = await ed.PDFDocument.create(); const listas = new Map();
  for (const [id, pdf] of abiertos) {
    const g = van.filter((p) => p.fuente === id && !comoImagen.has(p)); if (!g.length) continue;
    // En una sola copia, para que las hojas sigan compartiendo letras y logotipos
    const copias = await sal.copyPages(pdf, g.map((p) => p.indice));
    g.forEach((p, k) => { if (p.giro) copias[k].setRotation(ed.degrees((copias[k].getRotation().angle + p.giro) % 360)); listas.set(p, copias[k]); });
  }
  if (comoImagen.size) {
    const g = [...comoImagen.keys()]; const b = await hacer(g.map((p) => ({ ...p, codificada: comoImagen.get(p) })));
    const copias = await sal.copyPages(await ed.PDFDocument.load(await b.arrayBuffer(), { updateMetadata: false }), g.map((_, k) => k));
    g.forEach((p, k) => listas.set(p, copias[k]));
  }
  for (const p of paginas) sal.addPage(listas.get(p));
  sal.setTitle(op.nombre); sal.setProducer('Escaner'); sal.setCreator('Escaner');
  const muestra = comoImagen.size ? [...comoImagen.values()][0] : null;
  return { blob: new Blob([await sal.save()], { type: 'application/pdf' }), iguales, muestra };
}
