// Listas del día: primitivas de guardado (un documento Firestore por lista,
// ver listaRef en core.js), acciones sobre redes/jugadores/espera y
// permisos de gestión.

/* ---------- Acciones sobre una lista concreta ---------- */

function getLista(fecha) {
  return state.listas[fecha];
}

// Lee, modifica y guarda una única lista. Si el documento no existe todavía
// se parte de una lista vacía (igual que antes), así que también sirve para
// crear implícitamente listas que no pasaron por crearLista.
async function updateLista(fecha, updater, opts = {}) {
  savingListas = true;
  const resultado = await guardarConAviso(async () => {
    return await db.runTransaction(async (tx) => {
      const ref = listaRef(fecha);
      const snap = await tx.get(ref);
      const actual = snap.exists ? sanitizeLista(JSON.parse(snap.data().data)) : emptyLista(sedeDeClave(fecha));
      const nueva = typeof updater === 'function' ? updater(actual) : updater;
      tx.set(ref, { data: JSON.stringify(nueva) });
      return nueva;
    });
  });
  savingListas = false;
  if (resultado) {
    state = { ...state, listas: { ...state.listas, [fecha]: resultado } };
    if (opts.render !== false) render();
  }
  return resultado;
}

// Crea la lista de un día si no existía ya (no pisa una que ya tenga datos).
async function crearLista(fecha) {
  savingListas = true;
  const resultado = await guardarConAviso(async () => {
    return await db.runTransaction(async (tx) => {
      const ref = listaRef(fecha);
      const snap = await tx.get(ref);
      if (snap.exists) return sanitizeLista(JSON.parse(snap.data().data)); // ya existe, no pisar
      const nueva = emptyLista(sedeDeClave(fecha));
      tx.set(ref, { data: JSON.stringify(nueva) });
      return nueva;
    });
  });
  savingListas = false;
  if (resultado) {
    state = { ...state, listas: { ...state.listas, [fecha]: resultado } };
    render();
  }
  return resultado;
}

async function borrarListaDoc(fecha) {
  savingListas = true;
  const resultado = await guardarConAviso(async () => {
    await listaRef(fecha).delete();
    return true;
  });
  savingListas = false;
  if (resultado) {
    const listas = { ...state.listas };
    delete listas[fecha];
    state = { ...state, listas };
    render();
  }
  return resultado;
}

function openNewRedModal(fecha) {
  newRedData = { fecha, nombre: '', balon: '', lineas: '', horaInicio: '', horaFin: '' };
  showNewRedModal = true;
  render();
}

function closeNewRedModal() {
  showNewRedModal = false;
  render();
}

// Texto para avisar de quién ha entrado desde la lista de espera.
// Nombre de una red para los mensajes: "la 1ª red de mañana" (o "la red" en
// las sedes de red fija, que solo tienen una).
function etiquetaRed(fecha, red, redes) {
  if (!red) return 'esta red';
  if (infoSede(fecha).redFija) return 'la red';
  return `la ${nombreRed(red, redes || (getLista(fecha) || {}).redes || [red])}`;
}

function textoPromovidos(fecha, promovidos) {
  if (!promovidos.length) return '';
  const redes = (getLista(fecha) || {}).redes || [];
  return ' ' + promovidos.map(p => {
    const red = etiquetaRed(fecha, redes.find(r => r.id === p.redId), redes);
    return `✅ ${p.nombre} entra en ${red}${p.desde ? ` desde las ${p.desde}` : ''}.`;
  }).join(' ');
}

async function confirmNewRed() {
  const { fecha, nombre, balon, lineas, horaInicio, horaFin } = newRedData;
  if (infoSede(fecha).redFija) return; // las sedes de red fija no admiten redes nuevas
  if (!nombre.trim() || !balon.trim() || !lineas.trim()) {
    alert('Debes indicar quién lleva la red, quién trae el balón y quién trae las líneas');
    return;
  }
  if (aMin(horaInicio) == null || aMin(horaFin) == null) {
    alert('Indica a qué hora empieza y a qué hora acaba la red');
    return;
  }
  if (aMin(horaFin) <= aMin(horaInicio)) {
    alert('La hora de fin tiene que ser posterior a la de inicio');
    return;
  }

  let nuevoNumero = 0;
  let nuevaId = null;
  let promovidos = [];
  await updateLista(fecha, prev => {
    nuevoNumero = prev.redes.length + 1;
    const nuevaRed = newRed(nuevoNumero, horaInicio, horaFin);
    nuevaId = nuevaRed.id;
    nuevaRed.materiales.balon = balon;
    nuevaRed.materiales.lineas = lineas;
    nuevaRed.materiales.red = nombre;

    // Quien lleva el material viene desde el principio de la red.
    const ahora = Date.now();
    const nombres = [...new Set([nombre.trim(), balon.trim(), lineas.trim()])];
    nuevaRed.jugadores = nombres.map((n, i) => ({ id: uid(), nombre: n, hora: horaInicio, ts: ahora + i, owner: DEVICE_ID }));

    // La gente en espera entra si le cuadra el horario de la nueva red.
    const r = reacomodar({ ...prev, redes: [...prev.redes, nuevaRed] });
    promovidos = r.promovidos;
    return {
      ...r.lista,
      historial: agregarHistorial(prev.historial, `🏐 ${nombre} creó la ${nombreRed(nuevaRed, r.lista.redes)} (${horaInicio}–${horaFin})`)
    };
  });

  showNewRedModal = false;
  const redes = (getLista(fecha) || {}).redes || [];
  const creada = redes.find(r => r.id === nuevaId);
  const titulo = creada ? nombreRed(creada, redes) : 'red';
  showNotify(`🏐 Nueva ${titulo} (${horaInicio} a ${horaFin}), la lleva ${nombre}. ¡Apuntaos aquí! ${urlParaFecha(fecha)}${textoPromovidos(fecha, promovidos)}`);
}

// Cambiar el horario de una red. Quien quede fuera no se borra: se le marca
// en la lista para que ajuste su hora.
async function setHorarioRed(fecha, redId, campo, valor) {
  const lista = getLista(fecha);
  const red = lista && lista.redes.find(r => r.id === redId);
  if (!red) return;
  const nueva = { ...red, [campo]: valor || '' };
  if (aMin(nueva.horaInicio) != null && aMin(nueva.horaFin) != null && aMin(nueva.horaFin) <= aMin(nueva.horaInicio)) {
    alert('La hora de fin tiene que ser posterior a la de inicio');
    render();
    return;
  }
  let promovidos = [];
  await updateLista(fecha, prev => {
    const r = reacomodar({
      ...prev,
      redes: prev.redes.map(x => x.id === redId ? { ...x, [campo]: valor || '' } : x)
    });
    promovidos = r.promovidos;
    return r.lista;
  });
  if (promovidos.length) showNotify(textoPromovidos(fecha, promovidos).trim());
}

function sendConvocatoria(fecha) {
  showNotify(`📣 Lista abierta ${descripcionLista(fecha)}. ¡Apúntate aquí! ${urlParaFecha(fecha)}`);
}

// Red de respaldo para una lista de red fija que se quedó sin ninguna (no
// debería pasar: nacen con ella y no se puede borrar).
function crearRedFija(fecha) {
  if (!infoSede(fecha).redFija) return;
  updateLista(fecha, prev => prev.redes.length > 0 ? prev : { ...prev, redes: [newRed(1)] });
}

function deleteRed(fecha, id) {
  if (infoSede(fecha).redFija) return; // la red de estas sedes no se borra
  const lista = getLista(fecha);
  const red = lista.redes.find(r => r.id === id);
  const etiqueta = etiquetaRed(fecha, red, lista.redes);
  if (!confirm(`¿Seguro que quieres borrar ${etiqueta}? Se perderán todos sus jugadores y lista de espera.`)) return;
  updateLista(fecha, prev => ({
    ...prev,
    redes: prev.redes.filter(r => r.id !== id).map((r, i) => ({ ...r, numero: i + 1 }))
  }));
  showNotify(`⚠️ Se ha borrado ${etiqueta} del ${descripcionLista(fecha)}.`);
}

function deleteLista(fecha) {
  if (!confirm(`¿Borrar toda la lista del ${descripcionLista(fecha)}? Se perderá todo lo apuntado.`)) return;
  borrarListaDoc(fecha);
  goToCalendar();
  showNotify(`🗑️ Se ha borrado la lista completa del ${descripcionLista(fecha)}.`);
}

function setLugar(fecha, val) {
  updateLista(fecha, prev => ({ ...prev, lugar: val }), { render: false });
}

function setMaterial(fecha, redId, tipo, nombre) {
  updateLista(fecha, prev => ({
    ...prev,
    redes: prev.redes.map(r => r.id === redId
      ? { ...r, materiales: { ...r.materiales, [tipo]: nombre } }
      : r)
  }));
}

// Apuntarse: a la red pedida si a esa hora hay hueco; si no, a otra red con
// hueco a esa hora; si no, a la que deje entrar antes (entrada a medias,
// esperando hasta que alguien se vaya); y si no, a la lista de espera.
async function joinRed(fecha, redId, nombre, hora, horaFin) {
  let resultado = null;
  await updateLista(fecha, prev => {
    const entry = { id: uid(), nombre, hora, ts: Date.now(), owner: DEVICE_ID };
    if (horaFin) entry.horaFin = horaFin;
    const sitio = elegirRed(prev.redes, entry, redId);
    if (sitio) {
      if (sitio.desde) entry.desde = sitio.desde;
      const red = prev.redes.find(r => r.id === sitio.redId);
      resultado = { etiqueta: etiquetaRed(fecha, red, prev.redes), pedida: sitio.redId === redId, desde: sitio.desde };
      return {
        ...prev,
        redes: prev.redes.map(r => r.id === sitio.redId ? { ...r, jugadores: [...r.jugadores, entry] } : r)
      };
    }
    resultado = { espera: true };
    return { ...prev, espera: [...(prev.espera || []), { ...entry, redPreferida: redId }] };
  });
  if (!resultado) return;
  if (resultado.espera) {
    alert(`A esa hora no hay hueco en ninguna red. ${nombre} queda en la lista de espera y entrará en cuanto se libere un sitio a su hora.`);
  } else if (resultado.desde) {
    alert(`A las ${hora} ${resultado.etiqueta} está llena. ${nombre} entra desde las ${resultado.desde} (antes, en espera; si se libera un sitio antes, entra antes).`);
  } else if (!resultado.pedida) {
    alert(`A esa hora esa red está llena, pero hay hueco en ${resultado.etiqueta}: ${nombre} queda apuntado ahí.`);
  }
}

// Cambiar la hora de llegada ('hora') o de salida ('horaFin') de alguien que
// ya está en una red. Si a la nueva hora no cabe, no se cambia.
async function updateHoraJugador(fecha, redId, entryId, campo, nuevaHora) {
  const lista = getLista(fecha);
  const red = lista && lista.redes.find(r => r.id === redId);
  const p = red && red.jugadores.find(x => x.id === entryId);
  if (!p) return;
  const valor = nuevaHora || (campo === 'hora' ? '—' : '');
  const nuevo = { ...p, [campo]: valor };
  delete nuevo.desde;
  const d = intervaloDeseado(red, nuevo);
  if (d.fin <= d.ini) {
    alert('La hora de salida tiene que ser posterior a la de llegada y estar dentro del horario de la red.');
    render();
    return;
  }
  const hueco = huecoPara(red, nuevo, entryId);
  if (!hueco) {
    alert('A esa hora la red ya está llena. Prueba otra hora u otra red.');
    render();
    return;
  }
  let promovidos = [];
  await updateLista(fecha, prev => {
    const r = reacomodar({
      ...prev,
      redes: prev.redes.map(x => x.id !== redId ? x : {
        ...x,
        jugadores: x.jugadores.map(j => {
          if (j.id !== entryId) return j;
          const q = { ...j, [campo]: valor };
          if (!q.horaFin) delete q.horaFin;
          if (hueco.desde) q.desde = hueco.desde; else delete q.desde;
          return q;
        })
      })
    });
    promovidos = r.promovidos;
    return r.lista;
  });
  if (hueco.desde) alert(`A esa hora la red está llena: entras desde las ${hueco.desde}.`);
  if (promovidos.length) showNotify(textoPromovidos(fecha, promovidos).trim());
}

function updateHora(fecha, redId, entryId, nuevaHora) {
  return updateHoraJugador(fecha, redId, entryId, 'hora', nuevaHora);
}

function updateHoraFin(fecha, redId, entryId, nuevaHora) {
  return updateHoraJugador(fecha, redId, entryId, 'horaFin', nuevaHora);
}

async function updateHoraEsperaCampo(fecha, entryId, campo, nuevaHora) {
  const valor = nuevaHora || (campo === 'hora' ? '—' : '');
  let promovidos = [];
  await updateLista(fecha, prev => {
    const r = reacomodar({
      ...prev,
      espera: (prev.espera || []).map(p => {
        if (p.id !== entryId) return p;
        const q = { ...p, [campo]: valor };
        if (!q.horaFin) delete q.horaFin;
        return q;
      })
    });
    promovidos = r.promovidos;
    return r.lista;
  });
  if (promovidos.length) showNotify(textoPromovidos(fecha, promovidos).trim());
}

function updateHoraEspera(fecha, entryId, nuevaHora) {
  return updateHoraEsperaCampo(fecha, entryId, 'hora', nuevaHora);
}

function updateHoraFinEspera(fecha, entryId, nuevaHora) {
  return updateHoraEsperaCampo(fecha, entryId, 'horaFin', nuevaHora);
}

// Quien está apuntado a una hora fuera del horario de su red se pasa entero
// a la red que le cuadra (ver cambiosDeRed).
async function moverARed(fecha, origenId, destinoId, personaId) {
  let movido = null;
  await updateLista(fecha, prev => {
    const p = (prev.redes.find(r => r.id === origenId) || { jugadores: [] }).jugadores.find(x => x.id === personaId);
    const nueva = moverPersona(prev, origenId, destinoId, personaId);
    if (!nueva) return prev;
    movido = p.nombre;
    const o = prev.redes.find(r => r.id === origenId);
    const d = prev.redes.find(r => r.id === destinoId);
    const r = reacomodar(nueva);
    return {
      ...r.lista,
      historial: agregarHistorial(prev.historial, `🔀 ${p.nombre} se cambió de ${etiquetaRed(fecha, o, prev.redes)} a ${etiquetaRed(fecha, d, prev.redes)}`)
    };
  });
  if (!movido) alert('Ya no hay sitio en esa red a esa hora.');
}

// Juntar redes (ver sugerenciasJuntar): pasa a una persona, o a todas las de
// la propuesta, a la otra red durante ese tramo.
async function pasarARed(fecha, origenId, destinoId, ini, fin, personaIds) {
  let pasados = [];
  await updateLista(fecha, prev => {
    let lista = prev;
    pasados = [];
    for (const id of personaIds) {
      const origen = lista.redes.find(r => r.id === origenId);
      const p = origen && origen.jugadores.find(x => x.id === id);
      const nueva = p && pasarPersona(lista, origenId, destinoId, id, ini, fin);
      if (nueva) { lista = nueva; pasados.push(p.nombre); }
    }
    if (!pasados.length) return prev;
    const o = prev.redes.find(r => r.id === origenId);
    const d = prev.redes.find(r => r.id === destinoId);
    const r = reacomodar(lista);
    return {
      ...r.lista,
      historial: agregarHistorial(prev.historial, `🔀 ${pasados.join(', ')} de ${etiquetaRed(fecha, o, prev.redes)} a ${etiquetaRed(fecha, d, prev.redes)} de ${aHora(ini)} a ${aHora(fin)}`)
    };
  });
  if (!pasados.length) alert('Ya no hay sitio en esa red para ese tramo.');
}

async function removeFromRed(fecha, redId, entryId) {
  const lista = getLista(fecha);
  const red = lista.redes.find(r => r.id === redId);
  const persona = red?.jugadores.find(p => p.id === entryId);
  const nombre = persona ? persona.nombre : 'esta persona';

  if (!red || !puedeGestionarRed(red, persona)) {
    alert('Solo esa persona, el creador de la red o un admin pueden quitar a alguien.');
    return;
  }

  const esPropia = persona && persona.owner === DEVICE_ID;
  const aviso = esPropia
    ? `Para quitarte de ${etiquetaRed(fecha, red, lista.redes)}, escribe tu nombre exacto:`
    : `Para quitar a ${nombre} de ${etiquetaRed(fecha, red, lista.redes)}, escribe su nombre exacto:`;
  const escrito = prompt(aviso);
  if (escrito === null) return;
  if (escrito.trim() !== nombre.trim()) {
    alert('El nombre no coincide. No se ha quitado a nadie.');
    return;
  }

  const textoHistorial = esPropia
    ? `➖ ${nombre} se quitó de ${etiquetaRed(fecha, red, lista.redes)}`
    : `➖ Se quitó a ${nombre} de ${etiquetaRed(fecha, red, lista.redes)}`;

  let promovidos = [];
  await updateLista(fecha, prev => {
    const r = reacomodar({
      ...prev,
      redes: prev.redes.map(x => x.id !== redId ? x : { ...x, jugadores: x.jugadores.filter(e => e.id !== entryId) })
    });
    promovidos = r.promovidos;
    return { ...r.lista, historial: agregarHistorial(prev.historial, textoHistorial) };
  });

  showNotify(`❌ ${nombre} se ha quitado de ${etiquetaRed(fecha, red, lista.redes)} del ${descripcionLista(fecha)}.${textoPromovidos(fecha, promovidos)}`);
}

function removeFromEspera(fecha, entryId) {
  const lista = getLista(fecha);
  const persona = (lista.espera || []).find(p => p.id === entryId);
  const nombre = persona ? persona.nombre : 'esta persona';

  if (!puedeGestionarEspera(lista, persona)) {
    alert('Solo esa persona, el creador de una red o un admin pueden quitar a alguien.');
    return;
  }

  const esPropia = persona && persona.owner === DEVICE_ID;
  const aviso = esPropia
    ? 'Para quitarte de la lista de espera, escribe tu nombre exacto:'
    : `Para quitar a ${nombre} de la lista de espera, escribe su nombre exacto:`;
  const escrito = prompt(aviso);
  if (escrito === null) return;
  if (escrito.trim() !== nombre.trim()) {
    alert('El nombre no coincide. No se ha quitado a nadie.');
    return;
  }

  const textoHistorial = esPropia
    ? `➖ ${nombre} se quitó de la lista de espera`
    : `➖ Se quitó a ${nombre} de la lista de espera`;

  updateLista(fecha, prev => ({
    ...prev,
    espera: (prev.espera || []).filter(p => p.id !== entryId),
    historial: agregarHistorial(prev.historial, textoHistorial)
  }));
}

function getAllMembers(lista) {
  const set = new Set();
  const redes = (lista && Array.isArray(lista.redes)) ? lista.redes : [];
  redes.forEach(r => (r.jugadores || []).forEach(j => set.add(j.nombre)));
  (lista && lista.espera || []).forEach(j => set.add(j.nombre));
  return [...set].sort();
}


/* ---------- Permisos: quién puede quitar a quién ---------- */

// Redes sin creatorOwner son de antes de esta funcionalidad: se mantiene
// el comportamiento anterior (cualquiera puede gestionarlas) para no
// bloquear listas ya existentes.
function puedeGestionarRed(red, persona) {
  if (isAdmin) return true;
  if (persona && persona.owner === DEVICE_ID) return true;
  if (!red.creatorOwner) return true;
  return red.creatorOwner === DEVICE_ID;
}

function puedeGestionarEspera(lista, persona) {
  if (isAdmin) return true;
  if (persona && persona.owner === DEVICE_ID) return true;
  const redesConCreador = (lista.redes || []).filter(r => r.creatorOwner);
  if (redesConCreador.length === 0) return true;
  return redesConCreador.some(r => r.creatorOwner === DEVICE_ID);
}

