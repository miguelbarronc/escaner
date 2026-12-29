// Documentos guardados en el propio teléfono (IndexedDB).
let abierta;
function abrir() {
  abierta ??= new Promise((ok, mal) => {
    const r = indexedDB.open('escaner', 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('documentos', { keyPath: 'id' });
      r.result.createObjectStore('paginas', { keyPath: 'id' });
    };
    r.onsuccess = () => {
      r.result.onclose = () => { abierta = null; };
      ok(r.result);
    };
    r.onerror = () => { abierta = null; mal(r.error); };
  });
  return abierta;
}

async function tx(tablas, modo, fn) {
  const db = await abrir();
  return new Promise((ok, mal) => {
    const t = db.transaction(tablas, modo); let r;
    t.oncomplete = () => ok(r?.result);
    t.onerror = () => mal(t.error);
    t.onabort = () => mal(t.error?.name === 'QuotaExceededError' ? new Error('No hay espacio en el teléfono. Borra documentos que ya hayas guardado.') : t.error || new Error('No se pudo guardar.'));
    r = fn(t);
  });
}

export const nuevoId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
export const documentos = () => tx(['documentos'], 'readonly', (t) => t.objectStore('documentos').getAll());
export const documento = (id) => tx(['documentos'], 'readonly', (t) => t.objectStore('documentos').get(id));
export const pagina = (id) => tx(['paginas'], 'readonly', (t) => t.objectStore('paginas').get(id));
/** Guarda documento y página juntos: o quedan los dos o ninguno.
 *  «fuente» es el PDF original de donde salió la hoja; se guarda una sola vez, junto a las páginas,
 *  sin cambiar la estructura de la base: los documentos de versiones anteriores siguen igual. */
export const guardar = (doc, pag, fuente) => tx(['documentos', 'paginas'], 'readwrite', (t) => {
  if (fuente) t.objectStore('paginas').put(fuente);
  if (pag) t.objectStore('paginas').put(pag);
  t.objectStore('documentos').put(doc);
});
/** Quita páginas (y los PDF originales que ya nadie usa). «doc» ya viene sin ellas. */
export const quitarPaginas = (doc, ids) => tx(['documentos', 'paginas'], 'readwrite', (t) => {
  for (const id of ids) t.objectStore('paginas').delete(id);
  t.objectStore('documentos').put(doc);
});
export const quitarDocumento = (doc) => tx(['documentos', 'paginas'], 'readwrite', (t) => {
  for (const p of [...doc.paginas, ...(doc.fuentes || []).map((id) => ({ id }))]) t.objectStore('paginas').delete(p.id);
  t.objectStore('documentos').delete(doc.id);
});
