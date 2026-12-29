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
/** Guarda documento y página juntos: o quedan los dos o ninguno. */
export const guardar = (doc, pag) => tx(['documentos', 'paginas'], 'readwrite', (t) => {
  if (pag) t.objectStore('paginas').put(pag);
  t.objectStore('documentos').put(doc);
});
export const quitarPagina = (doc, idPag) => tx(['documentos', 'paginas'], 'readwrite', (t) => {
  t.objectStore('paginas').delete(idPag);
  t.objectStore('documentos').put(doc);
});
export const quitarDocumento = (doc) => tx(['documentos', 'paginas'], 'readwrite', (t) => {
  for (const p of doc.paginas) t.objectStore('paginas').delete(p.id);
  t.objectStore('documentos').delete(doc.id);
});
