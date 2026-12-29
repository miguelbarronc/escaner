import * as db from './db.js';
import { blobALienzo, detectarHoja, enderezar, filtrar, imagenALienzo, lienzoABlob, liberar, reducir, ESQUINAS_COMPLETAS } from './imagen.js';
import { armarPdf, crearArchivos, nombreSeguro } from './exportar.js';
import { leerPdf } from './pdf.js';

export const VERSION = '1.2.0';
const $ = (id) => document.getElementById(id);
const pref = { filtro: 'color', formato: 'pdf', calidad: 'alta', hoja: 'carta', ...leerPref() };
function leerPref() { try { return JSON.parse(localStorage.getItem('escaner_pref')) || {}; } catch { return {}; } }
function guardarPref() { try { localStorage.setItem('escaner_pref', JSON.stringify(pref)); } catch { /* sin espacio: no es grave */ } }

let doc = null;      // documento abierto
let pag = null;      // página abierta
let recta = null;    // ImageData enderezada de la página abierta (para cambiar filtro rápido)
let recorte = null;  // { lienzo, esquinas, auto, alAceptar }
let archivos = [];

// ---------- Utilidades ----------
function ver(id) {
  for (const s of document.querySelectorAll('.vista')) s.hidden = s.id !== id;
  window.scrollTo(0, 0);
}
let relojAviso;
function aviso(t, ms = 4000) {
  $('aviso').textContent = t; $('aviso').hidden = false;
  clearTimeout(relojAviso); relojAviso = setTimeout(() => { $('aviso').hidden = true; }, ms);
}
let ocupadas = 0;
async function ocupado(texto, fn) {
  if (ocupadas) return undefined;
  ocupadas++; $('ocupadoTexto').textContent = texto; $('ocupado').hidden = false;
  await new Promise((r) => setTimeout(r, 40)); // deja que se pinte el mensaje
  try { return await fn(); } catch (e) { console.error(e); aviso(e?.message || 'Ocurrió un error.'); return undefined; } finally { ocupadas--; $('ocupado').hidden = true; }
}
function confirmar(texto, boton) {
  return new Promise((ok) => {
    const d = $('dlgConfirmar'); $('confTexto').textContent = texto; $('confSi').textContent = boton;
    d.returnValue = 'no'; d.onclose = () => ok(d.returnValue === 'si'); d.showModal();
  });
}
const dos = (n) => String(n).padStart(2, '0');
function nombreNuevo() {
  const f = new Date();
  return `Escaneo ${f.getFullYear()}-${dos(f.getMonth() + 1)}-${dos(f.getDate())} ${dos(f.getHours())}.${dos(f.getMinutes())}`;
}
const tamano = (b) => (b < 1048576 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1048576).toFixed(1)} MB`);
const plural = (n) => `${n} página${n === 1 ? '' : 's'}`;

// ---------- Lista ----------
async function verLista() {
  doc = null; pag = null; recta = null;
  const lista = (await db.documentos()).sort((a, b) => b.modificado - a.modificado);
  const ul = $('listaDocs'); ul.replaceChildren();
  $('sinDocs').hidden = lista.length > 0;
  for (const d of lista) {
    const li = document.createElement('button'); li.className = 'fila';
    const im = document.createElement('img'); im.alt = ''; if (d.paginas[0]) im.src = d.paginas[0].mini;
    const t = document.createElement('span'); const b = document.createElement('b'); b.textContent = d.nombre;
    const s = document.createElement('small');
    s.textContent = `${plural(d.paginas.length)} · ${new Date(d.modificado).toLocaleDateString('es-MX', { day: 'numeric', month: 'short', year: 'numeric' })}`;
    t.append(b, s); li.append(im, t); li.onclick = () => abrirDoc(d.id); ul.append(li);
  }
  ver('vLista');
}

// ---------- Documento ----------
let sel = null; // hojas marcadas para quitar o mover (Set de ids)
async function abrirDoc(id) {
  doc = await db.documento(id);
  if (!doc) return verLista();
  return pintarDoc();
}
function pintarDoc() {
  pag = null; recta = null; sel = null;
  $('docNombre').value = doc.nombre;
  const r = $('rejilla'); r.replaceChildren();
  doc.paginas.forEach((p, i) => {
    const b = document.createElement('button'); b.className = 'mini'; b.setAttribute('aria-label', `Página ${i + 1}`);
    const im = document.createElement('img'); im.src = p.mini; im.alt = '';
    const n = document.createElement('span'); n.textContent = i + 1;
    b.append(im, n); b.dataset.id = p.id; b.onclick = () => (sel ? marcar(p.id) : abrirPagina(i)); r.append(b);
  });
  $('btnExportar').disabled = $('btnReducir').disabled = !doc.paginas.length;
  pintarSeleccion(); ver('vDoc');
}

// ---------- Quitar y ordenar hojas ----------
const hojas = (n) => `${n} hoja${n === 1 ? '' : 's'}`;
function pintarSeleccion() {
  const n = sel?.size || 0;
  $('barraSel').hidden = !sel; $('barraDoc').hidden = Boolean(sel); $('selEmpezar').hidden = Boolean(sel) || !doc.paginas.length; $('selCancelar').hidden = !sel;
  $('docCuenta').textContent = !sel ? hojas(doc.paginas.length) : n ? `${hojas(n)} de ${doc.paginas.length}` : 'Toca las hojas para quitarlas, moverlas o guardarlas aparte';
  $('selQuitar').disabled = !n; $('selQuitar').textContent = n ? `Quitar ${n}` : 'Quitar';
  $('selAparte').disabled = !n; $('selMover').disabled = !n || n === doc.paginas.length;
  for (const b of $('rejilla').children) if (sel) b.setAttribute('aria-pressed', sel.has(b.dataset.id)); else b.removeAttribute('aria-pressed');
}
function marcar(id) { if (!sel.delete(id)) sel.add(id); pintarSeleccion(); }
$('selEmpezar').onclick = () => { sel = new Set(); pintarSeleccion(); };
$('selCancelar').onclick = () => { sel = null; pintarSeleccion(); };
/** Quita hojas del documento abierto. Si no queda ninguna, borra el documento. */
async function quitarHojas(ids) {
  const l = doc.paginas.filter((x) => !ids.includes(x.id));
  if (!l.length) { await db.quitarDocumento(doc); return verLista(); }
  const sobran = (doc.fuentes || []).filter((f) => !l.some((x) => x.fuente === f));
  const nuevo = { ...doc, paginas: l, modificado: Date.now() };
  if (doc.fuentes) nuevo.fuentes = doc.fuentes.filter((f) => !sobran.includes(f));
  await db.quitarPaginas(nuevo, [...ids, ...sobran]); doc = nuevo; return pintarDoc();
}
$('selQuitar').onclick = async () => {
  const ids = [...sel]; const todas = ids.length === doc.paginas.length;
  if (!await confirmar(todas ? 'Marcaste todas las hojas. ¿Borrar el documento completo de la app?' : `¿Quitar ${hojas(ids.length)} de este documento?`, todas ? 'Borrar' : 'Quitar')) return;
  await ocupado('Quitando…', () => quitarHojas(ids));
};
$('selMover').onclick = () => {
  const d = $('dlgMover'); const s = $('movDonde'); s.replaceChildren(new Option('Al inicio', ''));
  doc.paginas.forEach((p, i) => { if (!sel.has(p.id)) s.append(new Option(`Después de la hoja ${i + 1}`, p.id)); });
  s.selectedIndex = 0; d.returnValue = 'no';
  d.onclose = async () => {
    if (d.returnValue !== 'si' || !sel) return;
    const van = doc.paginas.filter((p) => sel.has(p.id)); const l = doc.paginas.filter((p) => !sel.has(p.id));
    l.splice(s.value ? l.findIndex((p) => p.id === s.value) + 1 : 0, 0, ...van);
    const nuevo = { ...doc, paginas: l, modificado: Date.now() };
    await ocupado('Moviendo…', async () => { await db.guardar(nuevo); doc = nuevo; pintarDoc(); });
  };
  d.showModal();
};

// ---------- Agregar fotos ----------
async function procesar(p, lienzo) {
  recta = enderezar(lienzo, p.esquinas, p.giro);
  await aplicarFiltro(p);
}
async function aplicarFiltro(p) {
  const c = imagenALienzo(filtrar(recta, p.filtro, p.tono));
  const b = await lienzoABlob(c, p.filtro === 'bn' ? 'image/png' : 'image/jpeg', 0.9);
  p.tipo = b.type; p.ancho = c.width; p.alto = c.height; p.resultado = await b.arrayBuffer();
  const m = reducir(c, 360); p.mini = m.toDataURL('image/jpeg', 0.7);
  if (m !== c) liberar(m); liberar(c);
}
/** Guarda la página; la miniatura vive en el documento para que la lista abra rápido. */
async function guardarPagina(p, fuente) {
  const { mini, ...datos } = p; const ficha = { id: p.id, mini }; if (p.fuente) ficha.fuente = p.fuente;
  const i = doc.paginas.findIndex((x) => x.id === p.id);
  const paginas = [...doc.paginas];
  if (i < 0) paginas.push(ficha); else paginas[i] = ficha;
  const nuevo = { ...doc, paginas, modificado: Date.now() };
  if (fuente) nuevo.fuentes = [...(doc.fuentes || []), fuente.id];
  await db.guardar(nuevo, datos, fuente);
  doc = nuevo;
}
/** Agrega las hojas de uno o varios PDF. Cada PDF entra completo o no entra. */
async function agregarPdfs(lista) {
  const esNuevo = !doc; const fallas = []; let dentro = 0; let borrosas = 0;
  doc ??= { id: db.nuevoId(), nombre: nombreSeguro(lista[0].name.replace(/\.pdf$/i, '')), creado: Date.now(), modificado: Date.now(), paginas: [] };
  await ocupado('Abriendo PDF…', async () => {
    for (const f of lista) {
      const antes = doc; const puestas = []; let fuente = null;
      try {
        await leerPdf(f, async ({ total, bytes, conservable }) => {
          if (total > 100 && !await confirmar(`«${f.name}» tiene ${total} hojas: puede tardar varios minutos y ocupar mucho espacio. ¿Abrirlo?`, 'Abrir')) return false;
          if (conservable) fuente = { id: `f${db.nuevoId()}`, docId: doc.id, bytes };
          return true;
        }, async (h, i, total) => {
          $('ocupadoTexto').textContent = `Abriendo hoja ${i + 1} de ${total}…`;
          const p = { ...h, id: db.nuevoId(), docId: doc.id, esquinas: [[0, 0], [1, 0], [1, 1], [0, 1]], giro: 0, filtro: 'original', tono: 0 };
          if (fuente) p.fuente = fuente.id;
          await guardarPagina(p, i === 0 ? fuente : null); puestas.push(p.id); dentro++; if (p.incompleta) borrosas++;
        });
      } catch (e) {
        console.error(e); fallas.push(e?.message || `No se pudo abrir «${f.name}».`);
        if (puestas.length) { // se quitan las hojas que alcanzaron a entrar, para no dejar un documento incompleto
          dentro -= puestas.length;
          if (antes.paginas.length) await db.quitarPaginas(antes, [...puestas, fuente?.id].filter(Boolean)); else await db.quitarDocumento(doc);
          doc = antes;
        }
      }
    }
  });
  if (doc.paginas.length) pintarDoc(); else await verLista();
  if (fallas.length) aviso(fallas.join(' '), 12000);
  else if (borrosas) aviso(`${borrosas === 1 ? 'Una hoja trae' : `${borrosas} hojas traen`} una imagen que aquí no se puede mostrar. Al guardar sale completa, pero no se reduce.`, 12000);
  else if (dentro && !esNuevo) aviso(`Se agregaron ${hojas(dentro)} al final.`);
}
async function agregar(fotos) {
  if (!fotos.length) return;
  doc ??= { id: db.nuevoId(), nombre: nombreNuevo(), creado: Date.now(), modificado: Date.now(), paginas: [] };
  const nuevaPag = async (lienzo, esquinas) => {
    const original = await (await lienzoABlob(lienzo, 'image/jpeg', 0.92)).arrayBuffer();
    const p = { id: db.nuevoId(), docId: doc.id, original, esquinas, giro: 0, filtro: pref.filtro, tono: 0 };
    await procesar(p, lienzo); await guardarPagina(p); recta = null;
  };
  if (fotos.length === 1) {
    const r = await ocupado('Buscando la hoja…', async () => {
      const lienzo = await blobALienzo(fotos[0]);
      return { lienzo, ...detectarHoja(lienzo) };
    });
    if (!r) return;
    abrirRecorte(r.lienzo, r.esquinas, r.segura, async (esquinas) => {
      const listo = await ocupado('Limpiando la página…', async () => { await nuevaPag(r.lienzo, esquinas); return true; });
      if (listo) { liberar(r.lienzo); recorte = null; pintarDoc(); }
    });
    return;
  }
  const dudosas = []; const fallas = []; let motivo = '';
  await ocupado('Procesando fotos…', async () => {
    for (let i = 0; i < fotos.length; i++) {
      $('ocupadoTexto').textContent = `Procesando foto ${i + 1} de ${fotos.length}…`;
      await new Promise((r) => setTimeout(r, 20));
      let lienzo; // una foto con problema no detiene a las demás
      try {
        lienzo = await blobALienzo(fotos[i]);
        const r = detectarHoja(lienzo);
        await nuevaPag(lienzo, r.esquinas); if (!r.segura) dudosas.push(doc.paginas.length);
      } catch (e) { console.error(e); fallas.push(i + 1); motivo = e?.message || ''; } finally { liberar(lienzo); }
    }
  });
  if (doc.paginas.length) pintarDoc(); else await verLista();
  if (fallas.length) aviso(`No se pudo agregar la foto ${fallas.join(', ')} de ${fotos.length}. ${motivo}`, 12000);
  else if (dudosas.length) aviso(`No distinguí el borde en la página ${dudosas.join(', ')}. Tócala y usa Recortar.`, 8000);
}

// ---------- Cámara continua: varias hojas sin salir ----------
let flujo = null; let tomas = []; let pideCamara = 0; let tomando = false;
function pararCamara() { pideCamara++; flujo?.getTracks().forEach((t) => t.stop()); flujo = null; $('camVideo').srcObject = null; }
async function prenderCamara() {
  pararCamara(); const turno = pideCamara;
  $('camError').hidden = true; $('camTomar').disabled = true;
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 4032 }, height: { ideal: 3024 } } });
    if (turno !== pideCamara) { s.getTracks().forEach((t) => t.stop()); return; } // ya se cerró la pantalla
    flujo = s; $('camVideo').srcObject = s; await $('camVideo').play();
    if (turno === pideCamara) $('camTomar').disabled = false;
  } catch (e) {
    if (turno !== pideCamara) return;
    console.warn(e);
    $('camError').textContent = 'No se pudo abrir la cámara dentro de la app. Revisa el permiso, o toca «Cámara iPhone» para tomar las fotos una por una.'; $('camError').hidden = false;
  }
}
function pintarTomas() {
  const n = tomas.length; $('camCuenta').textContent = n ? `${n} foto${n === 1 ? '' : 's'}` : '';
  $('camListo').disabled = !n || tomando; $('camQuitar').disabled = !n || tomando;
}
function vaciarTomas() { tomas.forEach((t) => URL.revokeObjectURL(t.img.src)); tomas = []; $('camTiras').replaceChildren(); pintarTomas(); }
function agregarToma(blob) {
  const img = new Image(); img.alt = `Foto ${tomas.length + 1}`; img.src = URL.createObjectURL(blob);
  tomas.push({ blob, img }); $('camTiras').append(img); $('camTiras').scrollLeft = 1e6;
}
for (const b of document.querySelectorAll('[data-camara]')) b.onclick = () => { vaciarTomas(); ver('vCamara'); prenderCamara(); };
$('camTomar').onclick = async () => {
  const v = $('camVideo'); if (tomando || !v.videoWidth) return;
  tomando = true; pintarTomas(); $('camMarco').className = 'toma';
  const c = document.createElement('canvas');
  try {
    c.width = v.videoWidth; c.height = v.videoHeight; c.getContext('2d').drawImage(v, 0, 0);
    setTimeout(() => { $('camMarco').className = ''; }, 120);
    agregarToma(await lienzoABlob(c, 'image/jpeg', 0.93));
  } catch (e) { aviso(e.message); } finally { liberar(c); tomando = false; pintarTomas(); }
};
$('camQuitar').onclick = () => { const t = tomas.pop(); if (t) { URL.revokeObjectURL(t.img.src); t.img.remove(); } pintarTomas(); };
$('camListo').onclick = async () => { const f = tomas.map((t) => t.blob); pararCamara(); vaciarTomas(); await agregar(f); };
$('camCancelar').onclick = async () => {
  if (tomas.length && !await confirmar(`¿Descartar ${tomas.length === 1 ? 'la foto tomada' : `las ${tomas.length} fotos tomadas`}?`, 'Descartar')) return;
  pararCamara(); vaciarTomas(); if (doc?.paginas.length) pintarDoc(); else verLista();
};
document.addEventListener('visibilitychange', () => { // iOS corta la cámara al cambiar de app; las fotos tomadas se conservan
  if ($('vCamara').hidden) return;
  if (document.hidden) pararCamara(); else prenderCamara();
});

// ---------- Recorte ----------
function abrirRecorte(lienzo, esquinas, segura, alAceptar) {
  recorte = { lienzo, esquinas: esquinas.map((p) => [...p]), alAceptar };
  const v = $('recLienzo'); const r = reducir(lienzo, 1400);
  v.width = r.width; v.height = r.height; v.getContext('2d').drawImage(r, 0, 0);
  if (r !== lienzo) liberar(r);
  $('recAyuda').textContent = segura ? 'Revisa las esquinas y muévelas si hace falta.' : 'No distinguí el borde: lleva los puntos a las esquinas de la hoja.';
  ver('vRecorte'); acomodarRecorte();
}
function acomodarRecorte() {
  if (!recorte || $('vRecorte').hidden) return;
  const m = $('recMarco'); const v = $('recLienzo'); const caja = $('recCaja');
  const k = Math.min((m.clientWidth - 32) / v.width, (m.clientHeight - 32) / v.height);
  caja.style.width = `${v.width * k}px`; caja.style.height = `${v.height * k}px`;
  pintarRecorte();
}
function pintarRecorte() {
  const e = recorte.esquinas; const w = $('recCaja').clientWidth; const h = $('recCaja').clientHeight;
  $('recSvg').setAttribute('viewBox', `0 0 ${w} ${h}`);
  const pts = e.map(([x, y]) => `${x * w},${y * h}`).join(' ');
  $('recPoli').setAttribute('points', pts);
  $('recSombra').setAttribute('d', `M0 0H${w}V${h}H0Z M${pts.replaceAll(' ', 'L')}Z`);
  const g = $('recPuntos');
  if (g.childElementCount !== 8) {
    g.replaceChildren();
    for (let i = 0; i < 8; i++) { const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle'); c.setAttribute('r', i < 4 ? 11 : 7); g.append(c); }
  }
  asas().forEach(([x, y], i) => { g.children[i].setAttribute('cx', x * w); g.children[i].setAttribute('cy', y * h); });
}
/** 4 esquinas y 4 puntos medios (mueven el lado completo) */
function asas() {
  const e = recorte.esquinas;
  return [...e, ...e.map((p, i) => { const q = e[(i + 1) % 4]; return [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]; })];
}
function convexo(q) {
  return q.every((p, i) => {
    const a = q[(i + 1) % 4]; const b = q[(i + 2) % 4];
    return (a[0] - p[0]) * (b[1] - a[1]) - (a[1] - p[1]) * (b[0] - a[0]) > 0.002;
  });
}
function lupa(x, y) {
  const l = $('lupa'); const c = l.getContext('2d'); const v = recorte.lienzo;
  const s = Math.max(v.width, v.height) / 14;
  c.fillStyle = '#000'; c.fillRect(0, 0, 240, 240);
  c.drawImage(v, x * v.width - s / 2, y * v.height - s / 2, s, s, 0, 0, 240, 240);
  c.strokeStyle = '#0a84ff'; c.lineWidth = 3; c.beginPath(); c.moveTo(120, 80); c.lineTo(120, 160); c.moveTo(80, 120); c.lineTo(160, 120); c.stroke();
  l.className = x < 0.5 ? 'der' : 'izq'; l.hidden = false;
}
{
  const m = $('recMarco'); let mov = null;
  m.addEventListener('pointerdown', (ev) => {
    if (!recorte || mov) return;
    const b = $('recCaja').getBoundingClientRect(); const px = ev.clientX - b.left; const py = ev.clientY - b.top;
    let i = -1; let min = 48;
    asas().forEach(([x, y], k) => { const d = Math.hypot(x * b.width - px, y * b.height - py) + (k > 3 ? 8 : 0); if (d < min) { min = d; i = k; } });
    if (i < 0) return;
    ev.preventDefault(); m.setPointerCapture(ev.pointerId);
    mov = { id: ev.pointerId, i, px: ev.clientX, py: ev.clientY, ini: recorte.esquinas.map((p) => [...p]), w: b.width, h: b.height };
  });
  m.addEventListener('pointermove', (ev) => {
    if (!mov || ev.pointerId !== mov.id || !recorte) return;
    const dx = (ev.clientX - mov.px) / mov.w; const dy = (ev.clientY - mov.py) / mov.h;
    const n = mov.ini.map((p) => [...p]); const lim = (v) => Math.min(1, Math.max(0, v));
    for (const k of mov.i < 4 ? [mov.i] : [mov.i - 4, (mov.i - 3) % 4]) n[k] = [lim(n[k][0] + dx), lim(n[k][1] + dy)];
    if (convexo(n)) { recorte.esquinas = n; pintarRecorte(); }
    const [x, y] = asas()[mov.i]; lupa(x, y);
  });
  const fin = (ev) => { if (mov && ev.pointerId === mov.id) { mov = null; $('lupa').hidden = true; } };
  m.addEventListener('pointerup', fin); m.addEventListener('pointercancel', fin);
  window.addEventListener('resize', acomodarRecorte);
}
$('recTodo').onclick = () => { recorte.esquinas = [[0, 0], [1, 0], [1, 1], [0, 1]]; pintarRecorte(); };
$('recAuto').onclick = () => ocupado('Buscando la hoja…', async () => {
  const r = detectarHoja(recorte.lienzo); recorte.esquinas = r.segura ? r.esquinas : ESQUINAS_COMPLETAS.map((p) => [...p]); pintarRecorte();
  if (!r.segura) aviso('No distinguí el borde de la hoja.');
});
$('recListo').onclick = () => recorte?.alAceptar(recorte.esquinas);
$('recCancelar').onclick = () => {
  liberar(recorte?.lienzo); recorte = null;
  if (pag) ver('vPagina'); else if (doc?.paginas.length) pintarDoc(); else verLista();
};

// ---------- Página ----------
let urlPag = null;
async function abrirPagina(i) {
  const p = await db.pagina(doc.paginas[i].id);
  if (!p) { aviso('No encontré esa página.'); return; }
  pag = { ...p, mini: doc.paginas[i].mini }; recta = null; pintarPagina(); ver('vPagina');
}
function pintarPagina() {
  const i = doc.paginas.findIndex((x) => x.id === pag.id); const n = doc.paginas.length;
  $('pagTitulo').textContent = `Página ${i + 1} de ${n}`;
  if (urlPag) URL.revokeObjectURL(urlPag);
  urlPag = URL.createObjectURL(new Blob([pag.resultado], { type: pag.tipo })); $('pagImg').src = urlPag;
  for (const b of $('filtros').children) b.setAttribute('aria-pressed', b.dataset.filtro === pag.filtro);
  $('tono').value = pag.tono; $('pagAntes').disabled = i === 0; $('pagDespues').disabled = i === n - 1;
}
async function cambiarPagina(cambios, desdeOriginal) {
  await ocupado('Aplicando…', async () => {
    const p = { ...pag, ...cambios };
    if (desdeOriginal || !recta) {
      const l = await blobALienzo(new Blob([p.original], { type: 'image/jpeg' }));
      await procesar(p, l); liberar(l);
    } else await aplicarFiltro(p);
    await guardarPagina(p); pag = p;
  });
  pintarPagina();
}
$('filtros').onclick = (e) => {
  const f = e.target.closest('button')?.dataset.filtro;
  if (!f || f === pag.filtro) return;
  pref.filtro = f; guardarPref(); cambiarPagina({ filtro: f });
};
$('tono').onchange = (e) => cambiarPagina({ tono: Number(e.target.value) });
$('pagGirar').onclick = () => cambiarPagina({ giro: (pag.giro + 90) % 360 }, true);
$('pagRecortar').onclick = async () => {
  const l = await ocupado('Abriendo…', () => blobALienzo(new Blob([pag.original], { type: 'image/jpeg' })));
  if (l) abrirRecorte(l, pag.esquinas, true, async (esquinas) => {
    await cambiarPagina({ esquinas }, true); liberar(l); recorte = null; ver('vPagina');
  });
};
async function mover(d) {
  const i = doc.paginas.findIndex((x) => x.id === pag.id); const l = [...doc.paginas];
  if (!l[i + d]) return;
  [l[i], l[i + d]] = [l[i + d], l[i]];
  const nuevo = { ...doc, paginas: l, modificado: Date.now() };
  await db.guardar(nuevo); doc = nuevo; pintarPagina(); aviso(`Ahora es la página ${i + d + 1}.`);
}
$('pagAntes').onclick = () => mover(-1);
$('pagDespues').onclick = () => mover(1);
$('pagBorrar').onclick = async () => {
  if (!await confirmar('¿Borrar esta página?', 'Borrar')) return;
  await quitarHojas([pag.id]);
};
$('pagVolver').onclick = pintarDoc;

// ---------- Botones del documento ----------
$('docVolver').onclick = verLista;
$('docNombre').onchange = async (e) => {
  doc.nombre = nombreSeguro(e.target.value); e.target.value = doc.nombre; doc.modificado = Date.now(); await db.guardar(doc);
};
$('docBorrar').onclick = async () => {
  if (!await confirmar(`¿Borrar «${doc.nombre}» del teléfono? Lo que ya hayas guardado en Archivos o Drive no se toca.`, 'Borrar')) return;
  await db.quitarDocumento(doc); verLista();
};
for (const id of ['camara', 'galeria']) {
  $(id).onchange = async (e) => { const f = [...e.target.files]; e.target.value = '';
    if (!f.length) return;
    // Desde la pantalla de cámara, la foto se suma a las ya tomadas
    if (id === 'camara' && !$('vCamara').hidden) { f.forEach(agregarToma); pintarTomas(); } else await agregar(f);
  };
}
for (const b of document.querySelectorAll('[data-abrir]')) b.onclick = () => $(b.dataset.abrir).click();
$('pdfs').onchange = async (e) => { const f = [...e.target.files]; e.target.value = ''; if (f.length) await agregarPdfs(f); };
$('btnAgregar').onclick = () => $('dlgAgregar').showModal();
for (const b of document.querySelectorAll('[data-cierra]')) b.addEventListener('click', () => $('dlgAgregar').close());

// ---------- Guardar / compartir ----------
function elegirPaginas(t, n) {
  if (!t.trim()) return [...Array(n).keys()];
  const s = new Set();
  for (const parte of t.split(',')) {
    const m = parte.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    const a = m && Number(m[1]); const b = m && Number(m[2] || m[1]);
    if (!m || a < 1 || b > n || a > b) throw new Error(`Páginas no válidas. Usa números del 1 al ${n}, por ejemplo 1,3-5.`);
    for (let i = a; i <= b; i++) s.add(i - 1);
  }
  return [...s].sort((a, b) => a - b);
}
function limpiarArchivos() { archivos = []; $('expListo').hidden = true; $('expCrear').hidden = false; }
/** Las hojas que vienen de un PDF conservan su tamaño: ahí no hay nada que elegir. */
const verHoja = () => { $('campoHoja').hidden = pref.formato !== 'pdf' || doc.paginas.every((p) => p.fuente); };
const bytesDe = async (id) => (await db.pagina(id))?.bytes;
$('btnExportar').onclick = () => {
  for (const c of ['formato', 'calidad', 'hoja']) $(c).value = pref[c];
  $('cuales').value = ''; verHoja();
  $('campoCuales').hidden = doc.paginas.length < 2; limpiarArchivos(); $('dlgExportar').showModal();
};
for (const c of ['formato', 'calidad', 'hoja']) $(c).onchange = (e) => {
  pref[c] = e.target.value; guardarPref(); verHoja(); limpiarArchivos();
};
$('cuales').oninput = limpiarArchivos;
$('expCerrar').onclick = () => $('dlgExportar').close();
// Dos toques a propósito: iOS solo permite compartir justo después de un toque.
$('expCrear').onclick = async () => {
  $('expCrear').disabled = true; $('expError').textContent = '';
  try {
    const lista = [];
    for (const i of elegirPaginas($('cuales').value, doc.paginas.length)) lista.push(await db.pagina(doc.paginas[i].id));
    archivos = await crearArchivos(lista, { ...pref, nombre: doc.nombre, bytesDe }, (a, t) => { $('expCrear').textContent = `Creando… ${a} de ${t}`; });
    $('expResumen').textContent = `${archivos.length === 1 ? archivos[0].name : `${archivos.length} archivos`} · ${tamano(archivos.reduce((s, f) => s + f.size, 0))}`;
    $('expListo').hidden = false; $('expCrear').hidden = true;
  } catch (e) { console.error(e); $('expError').textContent = e?.message || 'No se pudo crear el archivo.'; } finally { $('expCrear').disabled = false; $('expCrear').textContent = 'Crear archivo'; }
};
function descargar() {
  archivos.forEach((f, i) => setTimeout(() => {
    const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }, i * 400));
}
async function compartir(dialogo) {
  if (!navigator.canShare?.({ files: archivos })) { descargar(); return; }
  try { await navigator.share({ files: archivos }); $(dialogo).close(); } catch (e) { if (e.name !== 'AbortError') descargar(); }
}
$('expCompartir').onclick = () => compartir('dlgExportar');

// ---------- Reducir tamaño ----------
const LIMITE = 20e6; // Telegram no le deja a los programas abrir archivos de más de 20 MB
const NIVELES = [['alta', 'Sin reducir', 'Como está ahora'], ['media', 'Reducido', 'Se lee e imprime bien'], ['ligera', 'Más ligero', 'Para correo y WhatsApp'], ['minima', 'Lo más ligero', 'Revisa que se lea']];
let turnoRed = 0; let urlRed = null; let listos = {}; let nivelRed = null; let nombreRed = '';
function elegirNivel(k) {
  nivelRed = k; const r = listos[k];
  for (const b of $('redNiveles').children) b.setAttribute('aria-pressed', b.dataset.nivel === k);
  const nombre = nombreSeguro(k === 'alta' ? nombreRed : `${nombreRed} reducido`);
  archivos = [new File([r.blob], `${nombre}.pdf`, { type: 'application/pdf' })]; $('redCompartir').disabled = false;
  if (urlRed) URL.revokeObjectURL(urlRed); urlRed = null;
  const m = k !== 'alta' && r.muestra?.cab.includes('DCTDecode') ? r.muestra.datos : null;
  if (m) { urlRed = URL.createObjectURL(new Blob([m], { type: 'image/jpeg' })); $('redImg').src = urlRed; }
  $('redVista').hidden = !m;
  $('redNota').textContent = k === 'alta' ? '' : m ? `Así se verá. Desliza la muestra para revisar que se lea.${r.iguales ? ` ${r.iguales === 1 ? '1 hoja se queda igual porque ya es ligera.' : `${r.iguales} hojas se quedan igual porque ya son ligeras.`}` : ''}` : '';
}
/** 1,2,3,5 → «1-3, 5» */
function rangos(l) {
  const r = []; for (const n of l) { const u = r.at(-1); if (u && n === u[1] + 1) u[1] = n; else r.push([n, n]); }
  return r.map(([a, b]) => (a === b ? a : `${a}-${b}`)).join(', ');
}
$('btnReducir').onclick = () => abrirReducir(doc.paginas, doc.nombre, 'Reducir tamaño');
$('selAparte').onclick = () => {
  const l = doc.paginas.filter((p) => sel.has(p.id)); const n = rangos(l.map((p) => doc.paginas.indexOf(p) + 1));
  abrirReducir(l, `${doc.nombre} ${l.length === 1 ? 'hoja' : 'hojas'} ${n}`, `Guardar ${hojas(l.length)} aparte`);
};
async function abrirReducir(paginas, nombre, titulo) {
  nombreRed = nombreSeguro(nombre); $('redTitulo').textContent = titulo;
  const turno = ++turnoRed; listos = {}; nivelRed = null; archivos = [];
  $('redNiveles').replaceChildren(); $('redVista').hidden = true; $('redCompartir').disabled = true; $('redAhora').textContent = 'Preparando…'; $('redNota').textContent = '';
  $('dlgReducir').showModal();
  try {
    const lista = [];
    for (const p of paginas) { const r = await db.pagina(p.id); if (!r) throw new Error('No encontré una de las hojas.'); delete r.original; lista.push(r); }
    const abiertos = new Map(); let menor = Infinity;
    for (const [k, titulo, detalle] of NIVELES) {
      const op = { calidad: k, hoja: pref.hoja, nombre: nombreRed, bytesDe, abiertos };
      const paso = (a, t) => { if (turno !== turnoRed) throw new Error('cancelado'); $('redAhora').textContent = `Calculando «${titulo}»: hoja ${a} de ${t}…`; };
      let r = await armarPdf(lista, op, paso);
      if (k === 'minima' && r.blob.size > LIMITE) { const t = await armarPdf(lista, { ...op, todo: true }, paso); if (t.blob.size < r.blob.size) r = t; }
      if (turno !== turnoRed) return;
      if (r.blob.size > menor * 0.95) continue; // no vale la pena: casi no baja
      menor = r.blob.size; listos[k] = r;
      const b = document.createElement('button'); b.className = 'nivel'; b.dataset.nivel = k; b.setAttribute('aria-pressed', false);
      const linea = (e, t) => { const x = document.createElement(e); x.textContent = t; b.append(x); };
      linea('span', titulo); linea('small', `${detalle} · ${r.blob.size < LIMITE ? 'cabe en Telegram' : 'pasa de 20 MB'}`); linea('b', tamano(r.blob.size));
      b.onclick = () => elegirNivel(k); $('redNiveles').append(b);
    }
    const hay = Object.keys(listos); const ahora = tamano(listos.alta.blob.size);
    if (hay.length === 1) {
      $('redAhora').textContent = `Pesa ${ahora} y ya está compacto: así se guarda.`; if (!nivelRed) elegirNivel('alta');
    } else {
      $('redAhora').textContent = `Ahora pesa ${ahora}. Elige cómo lo quieres:`;
      if (!nivelRed) elegirNivel(hay.find((k) => k !== 'alta' && listos[k].blob.size < LIMITE) || hay.at(-1));
    }
  } catch (e) { if (turno === turnoRed) { console.error(e); $('redAhora').textContent = e?.message || 'No se pudo reducir.'; } }
}
$('dlgReducir').addEventListener('close', () => { turnoRed++; listos = {}; archivos = []; $('redImg').removeAttribute('src'); if (urlRed) URL.revokeObjectURL(urlRed); urlRed = null; });
$('redCerrar').onclick = () => $('dlgReducir').close();
$('redCompartir').onclick = () => compartir('dlgReducir');

// ---------- Arranque ----------
$('version').textContent = `Versión ${VERSION}`;
const instalada = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
$('instalar').hidden = Boolean(instalada) || !/iPhone|iPad/.test(navigator.userAgent);
navigator.storage?.persist?.().catch(() => {});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch((e) => console.warn(e));
verLista().catch((e) => aviso(`No se pudo abrir el almacenamiento: ${e?.message || e}`));
