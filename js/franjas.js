// Plazas por franja horaria.
//
// Cada red tiene un horario (horaInicio–horaFin) y cada persona una hora de
// llegada (`hora`) y, opcionalmente, de salida (`horaFin`; si no la pone se
// queda hasta que acaba la red). Una red no está "llena" sin más: lo está en
// los tramos del día en los que ya hay CAPACIDAD_RED personas a la vez.
//
// Reglas:
// - Nadie que ya esté dentro pierde su sitio porque llegue otro con más horas
//   libres: la prioridad es el orden de apuntado (ts), solo entre quien cabe.
// - Si a tu hora no hay hueco pero lo habrá más tarde (porque alguien se va),
//   entras desde ese momento (`desde`) y hasta entonces estás a la espera.
// - Si a una misma hora dos redes están a medio llenar y caben en una, se
//   propone juntarlas (sugerenciasJuntar).
//
// Redes y personas de antes de esta funcionalidad no tienen horas: la red
// cuenta como abierta todo el día y la persona sin hora como que llega al
// empezar la red, así que una red antigua se comporta igual que antes
// (se llena al llegar a CAPACIDAD_RED personas).
//
// Todo aquí es puro (sin Firestore ni DOM) para poder probarlo aparte.

const CAPACIDAD_RED = 6;
const MINIMO_RED = 4; // por debajo de esto, una red "no da para jugar bien"
const DIA_INICIO = 0;
const DIA_FIN = 24 * 60;

function aMin(hhmm) {
  if (typeof hhmm !== 'string') return null;
  const m = hhmm.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function aHora(min) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

// Mañana / tarde: según la hora a la que empieza la red. Dentro de cada turno
// las redes se ordenan por hora de inicio y se numeran (1ª de mañana, 1ª de
// tarde...). `numero` sigue guardado en los datos, pero solo para desempatar.
const CORTE_TARDE = 14 * 60;
const TURNOS = [
  { id: 'manana', nombre: 'Mañana', icono: '☀️', texto: 'de mañana' },
  { id: 'tarde', nombre: 'Tarde', icono: '🌇', texto: 'de tarde' },
  { id: 'sin', nombre: 'Sin horario', icono: '🕐', texto: 'sin horario' }
];

function turnoRed(red) {
  const ini = aMin(red && red.horaInicio);
  if (ini == null || aMin(red && red.horaFin) == null) return 'sin';
  return ini < CORTE_TARDE ? 'manana' : 'tarde';
}

function redesOrdenadas(redes) {
  const orden = id => TURNOS.findIndex(t => t.id === id);
  return [...(redes || [])].sort((a, b) =>
    orden(turnoRed(a)) - orden(turnoRed(b)) ||
    (aMin(a.horaInicio) ?? 0) - (aMin(b.horaInicio) ?? 0) ||
    (a.numero || 0) - (b.numero || 0));
}

// Posición de la red dentro de su turno (1, 2...).
function ordinalEnTurno(red, redes) {
  const turno = turnoRed(red);
  return redesOrdenadas(redes).filter(r => turnoRed(r) === turno).findIndex(r => r.id === red.id) + 1;
}

// "1ª red de mañana", "2ª red de tarde"...
function nombreRed(red, redes) {
  const turno = TURNOS.find(t => t.id === turnoRed(red));
  return `${ordinalEnTurno(red, redes)}ª red ${turno.texto}`;
}

function capacidadRed(_red) {
  return CAPACIDAD_RED;
}

function ventanaRed(red) {
  const ini = aMin(red && red.horaInicio);
  const fin = aMin(red && red.horaFin);
  return {
    ini: ini == null ? DIA_INICIO : ini,
    fin: (fin == null || (ini != null && fin <= ini)) ? DIA_FIN : fin
  };
}

function tieneHorario(red) {
  return aMin(red && red.horaInicio) != null && aMin(red && red.horaFin) != null;
}

// Lo que la persona QUIERE jugar (sin tener en cuenta huecos).
function intervaloDeseado(red, p) {
  const v = ventanaRed(red);
  const ini = aMin(p.hora);
  const fin = aMin(p.horaFin);
  const a = Math.max(ini == null ? v.ini : ini, v.ini);
  const b = Math.min(fin == null ? v.fin : fin, v.fin);
  return { ini: a, fin: Math.max(a, b) };
}

// Lo que de verdad ocupa en la red: si entró a medias, desde `desde`.
function intervaloOcupado(red, p) {
  const d = intervaloDeseado(red, p);
  const desde = aMin(p.desde);
  const ini = desde == null ? d.ini : Math.max(d.ini, desde);
  return { ini, fin: Math.max(ini, d.fin) };
}

// Personas en la red en el minuto t.
function ocupacionEn(red, t, excluirId) {
  return red.jugadores.filter(p => {
    if (p.id === excluirId) return false;
    const i = intervaloOcupado(red, p);
    return i.ini <= t && t < i.fin;
  }).length;
}

// Puntos de corte: donde empieza o acaba alguien, o la red.
function cortes(red, extra = []) {
  const v = ventanaRed(red);
  const set = new Set([v.ini, v.fin, ...extra]);
  red.jugadores.forEach(p => {
    const i = intervaloOcupado(red, p);
    set.add(i.ini);
    set.add(i.fin);
  });
  return [...set].filter(t => t >= v.ini && t <= v.fin).sort((a, b) => a - b);
}

// Máximo de gente a la vez en [a, b).
function ocupacionMaxima(red, a, b, excluirId) {
  if (b <= a) return 0;
  const puntos = cortes(red, [a]).filter(t => t >= a && t < b);
  return Math.max(0, ...puntos.map(t => ocupacionEn(red, t, excluirId)));
}

function cabe(red, a, b, excluirId) {
  return ocupacionMaxima(red, a, b, excluirId) < capacidadRed(red);
}

// Tramos consecutivos de la red con su ocupación: [{ini, fin, n}]. Se juntan
// los tramos seguidos con el mismo número de personas.
function tramosRed(red) {
  const c = cortes(red);
  const tramos = [];
  for (let i = 0; i < c.length - 1; i++) {
    const n = ocupacionEn(red, c[i]);
    const prev = tramos[tramos.length - 1];
    if (prev && prev.n === n && prev.fin === c[i]) prev.fin = c[i + 1];
    else tramos.push({ ini: c[i], fin: c[i + 1], n });
  }
  return tramos;
}

// Llena = no queda hueco en ningún momento de su horario.
function redLlena(red) {
  const cap = capacidadRed(red);
  const tramos = tramosRed(red);
  return tramos.length > 0 && tramos.every(t => t.n >= cap);
}

// Primera hora en la que se juega de verdad (para saber cuándo montarla).
function primeraHoraConGente(red) {
  const tramos = tramosRed(red).filter(t => t.n > 0);
  return tramos.length ? tramos[0].ini : null;
}

// Dónde puede entrar `p` (que pide jugar en `red`): entera si cabe, o desde
// el primer momento a partir del cual ya cabe hasta el final. null si nada.
function huecoPara(red, p, excluirId) {
  const d = intervaloDeseado(red, p);
  if (d.fin <= d.ini) return null;
  if (cabe(red, d.ini, d.fin, excluirId)) return { desde: null };
  const candidatos = cortes(red).filter(t => t > d.ini && t < d.fin);
  for (const t of candidatos) {
    if (cabe(red, t, d.fin, excluirId)) return { desde: aHora(t) };
  }
  return null;
}

// Elige red para una persona nueva. Preferencia: la red pedida si cabe
// entera; si no, cualquier otra en la que quepa entera; si no, la que le
// deje entrar antes (entrada parcial). null = a la lista de espera.
function elegirRed(redes, p, redPreferidaId) {
  const ordenadas = redesOrdenadas(redes);
  const preferidaPrimero = [...ordenadas.filter(r => r.id === redPreferidaId), ...ordenadas.filter(r => r.id !== redPreferidaId)];
  // Antes que nada, las redes abiertas a la hora a la que llega: no tiene
  // sentido meter a alguien de las 11:00 en una red que empieza a las 15:00
  // si hay otra en la que cabe a su hora.
  const orden = [
    ...preferidaPrimero.filter(r => !fueraDeHorario(r, p)),
    ...preferidaPrimero.filter(r => fueraDeHorario(r, p))
  ];
  for (const red of orden) {
    const h = huecoPara(red, p);
    if (h && h.desde == null) return { redId: red.id, desde: null };
  }
  let mejor = null;
  for (const red of orden) {
    const h = huecoPara(red, p);
    if (h && (!mejor || aMin(h.desde) < aMin(mejor.desde))) mejor = { redId: red.id, desde: h.desde };
  }
  return mejor;
}

function conDesde(p, desde) {
  const q = { ...p };
  if (desde == null) delete q.desde; else q.desde = desde;
  return q;
}

// Reacomoda tras cualquier cambio (alguien se va, cambia horas, nueva red):
// por orden de apuntado, quien entró a medias intenta adelantar su entrada y
// quien está en espera intenta entrar. Nunca se saca a nadie.
// Devuelve { lista, promovidos: [{nombre, redId, desde}] }.
function reacomodar(lista) {
  let redes = lista.redes.map(r => ({ ...r, jugadores: r.jugadores.slice() }));
  let espera = (lista.espera || []).slice();
  const promovidos = [];

  const candidatos = [
    ...redes.flatMap(r => r.jugadores.filter(p => p.desde).map(p => ({ tipo: 'parcial', p, redId: r.id }))),
    ...espera.map(p => ({ tipo: 'espera', p }))
  ].sort((a, b) => (a.p.ts || 0) - (b.p.ts || 0));

  for (const c of candidatos) {
    if (c.tipo === 'parcial') {
      const red = redes.find(r => r.id === c.redId);
      const h = huecoPara(red, conDesde(c.p, null), c.p.id);
      if (h && (h.desde == null || aMin(h.desde) < aMin(c.p.desde))) {
        red.jugadores = red.jugadores.map(x => x.id === c.p.id ? conDesde(x, h.desde) : x);
      }
    } else {
      const sitio = elegirRed(redes, c.p, c.p.redPreferida);
      if (sitio) {
        const red = redes.find(r => r.id === sitio.redId);
        const { redPreferida, ...limpio } = c.p;
        red.jugadores.push(conDesde(limpio, sitio.desde));
        espera = espera.filter(x => x.id !== c.p.id);
        promovidos.push({ nombre: c.p.nombre, redId: red.id, desde: sitio.desde });
      }
    }
  }
  return { lista: { ...lista, redes, espera }, promovidos };
}

// Propuestas de juntar redes: en un tramo en el que la red A tiene gente pero
// menos de MINIMO_RED, y la red B tiene sitio para todos ellos durante ese
// tramo entero, se propone que los de A se pasen a B. Se mueve la red con
// menos gente; con empate, la que se monta más tarde.
// Devuelve [{origenId, destinoId, ini, fin, personas: [ids]}].
function sugerenciasJuntar(redes) {
  const res = [];
  for (const A of redes) {
    for (const tramo of tramosRed(A)) {
      if (tramo.n === 0 || tramo.n >= MINIMO_RED) continue;
      const personas = A.jugadores.filter(p => {
        const i = intervaloOcupado(A, p);
        return i.ini < tramo.fin && tramo.ini < i.fin;
      });
      let mejor = null;
      for (const B of redes) {
        if (B.id === A.id) continue;
        const vb = ventanaRed(B);
        if (tramo.ini < vb.ini || tramo.fin > vb.fin) continue;
        const nB = ocupacionMaxima(B, tramo.ini, tramo.fin);
        const nBmin = Math.min(...cortes(B, [tramo.ini]).filter(t => t >= tramo.ini && t < tramo.fin).map(t => ocupacionEn(B, t)));
        if (nBmin === 0) continue; // B vacía en ese tramo: no hay a quién unirse
        if (nB + tramo.n > capacidadRed(B)) continue;
        // Se mueve la que tiene menos; con empate, la que empieza más tarde.
        if (nBmin < tramo.n) continue;
        if (nBmin === tramo.n) {
          const pa = primeraHoraConGente(A) ?? 0;
          const pb = primeraHoraConGente(B) ?? 0;
          if (pa < pb || (pa === pb && A.numero < B.numero)) continue;
        }
        if (!mejor || nBmin > mejor.n) mejor = { B, n: nBmin };
      }
      if (mejor) {
        res.push({ origenId: A.id, destinoId: mejor.B.id, ini: tramo.ini, fin: tramo.fin, personas: personas.map(p => p.id) });
      }
    }
  }
  // Juntar tramos seguidos de la misma pareja de redes.
  const juntas = [];
  for (const s of res) {
    const prev = juntas.find(j => j.origenId === s.origenId && j.destinoId === s.destinoId && j.fin === s.ini);
    if (prev) { prev.fin = s.fin; prev.personas = [...new Set([...prev.personas, ...s.personas])]; }
    else juntas.push({ ...s });
  }
  return juntas;
}

// ¿La hora de llegada de la persona cae fuera del horario de su red? (p. ej.
// apuntada a las 11:00 en una red que empieza a las 15:00). Sin hora no cuenta.
function fueraDeHorario(red, p) {
  if (!tieneHorario(red)) return false;
  const h = aMin(p.hora);
  if (h == null) return false;
  const v = ventanaRed(red);
  return h < v.ini || h >= v.fin;
}

// Para quien está fuera del horario de su red: otra red en la que, a su
// hora, quepa entera. Devuelve {personaId, origenId, destinoId|null}; con
// destinoId null es que no hay ninguna otra red que le cuadre.
function cambiosDeRed(redes) {
  const res = [];
  for (const A of redes) {
    for (const p of A.jugadores) {
      if (!fueraDeHorario(A, p)) continue;
      const h = aMin(p.hora);
      const destino = redesOrdenadas(redes).find(B => {
        if (B.id === A.id || !tieneHorario(B)) return false;
        const v = ventanaRed(B);
        if (h < v.ini || h >= v.fin) return false;
        const hueco = huecoPara(B, conDesde(p, null));
        return hueco && hueco.desde == null;
      });
      res.push({ personaId: p.id, origenId: A.id, destinoId: destino ? destino.id : null });
    }
  }
  return res;
}

// Mueve a una persona entera de una red a otra (con su hora y su orden de
// apuntado). null si en la de destino no cabe.
function moverPersona(lista, origenId, destinoId, personaId) {
  const origen = lista.redes.find(r => r.id === origenId);
  const destino = lista.redes.find(r => r.id === destinoId);
  const p = origen && origen.jugadores.find(x => x.id === personaId);
  if (!p || !destino) return null;
  const limpio = conDesde(p, null);
  const hueco = huecoPara(destino, limpio);
  if (!hueco || hueco.desde != null) return null;
  return {
    ...lista,
    redes: lista.redes.map(r => {
      if (r.id === origenId) return { ...r, jugadores: r.jugadores.filter(x => x.id !== personaId) };
      if (r.id === destinoId) return { ...r, jugadores: [...r.jugadores, limpio] };
      return r;
    })
  };
}

// Pasa a una persona de la red origen a la destino durante [ini, fin).
// Lo que juega fuera de ese tramo se queda en la red origen.
function pasarPersona(lista, origenId, destinoId, personaId, ini, fin) {
  const origen = lista.redes.find(r => r.id === origenId);
  const destino = lista.redes.find(r => r.id === destinoId);
  const p = origen && origen.jugadores.find(x => x.id === personaId);
  if (!p || !destino) return null;
  const i = intervaloOcupado(origen, p);
  const a = Math.max(i.ini, ini);
  const b = Math.min(i.fin, fin);
  if (b <= a || !cabe(destino, a, b)) return null;

  const enDestino = { id: uid(), nombre: p.nombre, hora: aHora(a), horaFin: aHora(b), ts: p.ts, owner: p.owner };
  const quedaAntes = i.ini < a;
  const quedaDespues = b < i.fin;
  let jugadoresOrigen = origen.jugadores.filter(x => x.id !== personaId);
  if (quedaDespues) {
    const resto = { ...conDesde(p, null), hora: aHora(b) };
    if (quedaAntes) {
      // Juega antes y después del tramo: dos entradas en la red de origen.
      jugadoresOrigen.push({ ...conDesde(p, null), hora: aHora(i.ini), horaFin: aHora(a) });
      resto.id = uid();
    }
    jugadoresOrigen.push(resto);
  } else if (quedaAntes) {
    jugadoresOrigen.push({ ...conDesde(p, null), hora: aHora(i.ini), horaFin: aHora(a) });
  }

  return {
    ...lista,
    redes: lista.redes.map(r => {
      if (r.id === origenId) return { ...r, jugadores: jugadoresOrigen };
      if (r.id === destinoId) return { ...r, jugadores: [...r.jugadores, enDestino] };
      return r;
    })
  };
}

if (typeof module !== 'undefined') {
  module.exports = {
    CAPACIDAD_RED, MINIMO_RED, TURNOS, turnoRed, redesOrdenadas, nombreRed, aMin, aHora, ventanaRed, tieneHorario, intervaloDeseado,
    intervaloOcupado, ocupacionMaxima, cabe, tramosRed, redLlena, primeraHoraConGente,
    huecoPara, elegirRed, reacomodar, sugerenciasJuntar, pasarPersona, fueraDeHorario, cambiosDeRed, moverPersona
  };
}
