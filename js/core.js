// Núcleo de la app: arranque de Firebase, constantes globales, estado reactivo,
// identidad de dispositivo/admin, aviso de WhatsApp y navegación.

const firebaseConfig = {
  apiKey: "AIzaSyArP-V_vPSaIPz_ulWbP07rvPKDJSPVp1s",
  authDomain: "volea-beach-forever.firebaseapp.com",
  projectId: "volea-beach-forever",
  storageBucket: "volea-beach-forever.firebasestorage.app",
  messagingSenderId: "362602975964",
  appId: "1:362602975964:web:d5674876d2e68d8c6f9a19"
};

firebase.initializeApp(firebaseConfig);
const db = firebase.firestore();
const auth = firebase.auth();
// Documento histórico: todo el estado en un único blob JSON. Se deja de
// escribir en cuanto arranca la migración a documentos por entidad (ver
// migrarSiHaceFalta en main.js), pero se conserva para siempre como copia
// de seguridad de todo lo anterior — nunca se borra ni se sobreescribe.
const DOC_REF = db.collection('volea').doc('lista-actual');

// A partir de aquí cada torneo y cada lista de un día vive en su propio
// documento dentro de la misma colección 'volea' (las reglas de seguridad
// de Firestore solo cubren volea/{docId}, un único segmento de ruta, así
// que no sirven colecciones nuevas ni subcolecciones). El prefijo 'dia-' se
// eligió para las listas, no 'lista-', porque 'lista-actual' también
// empieza por 'lista-' y colisionaría con la consulta de rango por prefijo
// que enumera todas las listas (ver PREFIJO_DIA en main.js).
const PREFIJO_TORNEO = 'torneo-';
const PREFIJO_DIA = 'dia-';
function torneoRef(id) { return DOC_REF.parent.doc(PREFIJO_TORNEO + id); }
function listaRef(fecha) { return DOC_REF.parent.doc(PREFIJO_DIA + fecha); }

// Sedes: un mismo día puede tener una lista en cada sede. La "clave" de una
// lista (lo que en el resto del código se llama `fecha` al pasarla a
// getLista/updateLista/listaRef…) es 'YYYY-MM-DD' para la playa — idéntica a la
// de antes de existir las sedes, así que ninguna lista ni documento existente
// cambia — y 'YYYY-MM-DD-<sede>' para las demás (p. ej. '2026-10-30-echevarri').
// Los documentos siguen empezando por 'dia-', así que ni la consulta por
// prefijo ni las reglas de Firestore (dia-.*) necesitan cambios.
const SEDES = {
  playa: {
    id: 'playa', nombre: 'Playa', icono: '🏖️', enLugar: 'en la playa',
    lugarDefecto: '', placeholderLugar: 'Lugar (Ereaga, etc.)',
    // La red del parque ya está puesta y es una sola: no se pueden crear
    // redes nuevas ni hay que apuntar quién lleva la red.
    redFija: false
  },
  echevarri: {
    id: 'echevarri', nombre: 'Echevarri', icono: '🌳', enLugar: 'en Echevarri',
    lugarDefecto: 'Parque de Echevarri', placeholderLugar: 'Lugar (parque de Echevarri)',
    redFija: true
  }
};
const SEDES_ORDEN = ['playa', 'echevarri'];
const SEDE_DEFECTO = 'playa';

function claveLista(fecha, sede) {
  return (!sede || sede === SEDE_DEFECTO) ? fecha : `${fecha}-${sede}`;
}
function fechaDeClave(clave) { return clave.slice(0, 10); }
function sedeDeClave(clave) {
  const sede = clave.slice(11);
  return SEDES[sede] ? sede : SEDE_DEFECTO;
}
function infoSede(clave) { return SEDES[sedeDeClave(clave)]; }

// La capacidad y si una red está llena se calculan por franja horaria: ver
// js/franjas.js (capacidadRed, redLlena).
function hayRedConHueco(redes) {
  return (redes || []).some(r => !redLlena(r));
}

// Usa window.location.origin (no una URL fija) para que el enlace del
// mensaje de WhatsApp siempre apunte al dominio real desde el que corre
// la app, aunque cambie de hosting/dominio. Incluye RUTA_SECRETA porque
// rutaValida() rechaza cualquier ruta que no sea exactamente esa (o
// /t/<id>): sin ella el enlace cae en la página señuelo de 404.
// Recibe la clave de la lista: para la playa el enlace es el de siempre
// (los antiguos de WhatsApp siguen abriendo la playa); para otras sedes añade
// &sede=<sede>.
function urlParaFecha(clave) {
  const sede = sedeDeClave(clave);
  const extra = sede === SEDE_DEFECTO ? '' : `&sede=${sede}`;
  return `${window.location.origin}${RUTA_SECRETA}/?fecha=${fechaDeClave(clave)}${extra}`;
}
const MESES = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];
const DIAS_SEMANA = ['L','M','X','J','V','S','D'];
const CATEGORIAS_TORNEO = ['masculino', 'femenino', 'mixto', 'género libre'];
const PUNTOS_POR_SET_DEFAULT = 15;
// Tope de puntos: al llegarlo se gana el set aunque la ventaja sea de un solo punto,
// para que no se alargue indefinidamente esperando los 2 puntos de diferencia.
const PUNTOS_MAXIMO_DEFAULT = PUNTOS_POR_SET_DEFAULT + 6;
const NUM_SETS_DEFAULT = 3;
const NUM_CAMPOS_DEFAULT = 1;
const DURACION_PARTIDO_DEFAULT = 20;

let state = null;        // { listas: { 'YYYY-MM-DD': { lugar, redes } }, torneos: { id: Torneo } }
let loading = true;
// Un flag por tipo de entidad (en vez de uno global): al escribir solo se
// toca el documento de ese torneo o esa lista, así que un guardado en un
// torneo ya no tiene por qué bloquear la sincronización de las listas (ni
// viceversa).
let savingTorneos = false;
let savingListas = false;

// vista actual: { screen: 'calendar', calYear, calMonth } o { screen: 'list', fecha } o { screen: 'torneo', torneoId }
let view = { screen: 'calendar', calYear: null, calMonth: null };
// true si se ha entrado directamente con /t/<id> (ver getRutaTorneoId en
// main.js): oculta el botón de volver al calendario para que quien reciba el
// enlace de un torneo no acabe viendo el calendario ni las listas de partidos
// diarios, y evita conectar con las listas por Firestore. Se queda a true el
// resto de la sesión aunque luego se navegue entre torneos simultáneos con
// el selector de bloque.
let entradaPorEnlaceTorneo = false;
let showNewListModal = false;
let newListData = { fecha: null, sede: 'playa' }; // se inicializa en openNewListModal()
let showNewRedModal = false;
let newRedData = { fecha: null, nombre: '', balon: '', lineas: '', horaInicio: '', horaFin: '' };
let notifyMessage = null;
let showHistorial = false;
let showNewTorneoModal = false;
let newTorneoData = null; // se inicializa en openNewTorneoModal()
let showEditarTorneoModal = false;
let editTorneoData = null; // se inicializa en openEditarTorneoModal()

// Estado efímero (solo en este navegador, no se guarda en Firestore): qué
// resultados se están editando ahora mismo. Un partido/set con resultado ya
// guardado se muestra cerrado (marcador + botón editar) salvo que su
// identificador esté aquí; uno sin resultado siempre se muestra editable.
let partidosGrupoEnEdicion = new Set();
let setsEliminatoriaEnEdicion = new Set(); // claves `${partidoId}:${setIndex}`

function uid() {
  return Math.random().toString(36).slice(2, 10);
}

function getDeviceId() {
  try {
    let id = localStorage.getItem('voley_device_id');
    if (!id) {
      id = uid() + uid();
      localStorage.setItem('voley_device_id', id);
    }
    return id;
  } catch (e) {
    return uid() + uid(); // localStorage no disponible: identidad efímera
  }
}

const DEVICE_ID = getDeviceId();

// Ruta que hay que teclear para que la app cargue de verdad (ver rutaValida()
// en main.js). Al ser una web estática el código (y por tanto esta ruta) es
// visible para quien mire el código fuente, así que solo evita llegar por
// casualidad o adivinando, no es seguridad real.
const RUTA_SECRETA = '/karma';

// Login de admin: se limpia la sesión de una versión antigua de la app que
// usaba un PIN comparado en el propio navegador (visible con F12 y que no
// protegía nada). El PIN ha sido reemplazado por Firebase Authentication —
// la contraseña vive en el servidor, no en este código — y es lo que aplican
// de verdad las reglas de Firestore (firestore.rules). El limpiado es
// silencioso: si alguien seguía con sesión de la versión vieja, simplemente
// deja de estar en modo admin y tiene que volver a entrar con la contraseña
// nueva.
try { localStorage.removeItem('voley_admin'); } catch (e) {}

// Identificador de la cuenta admin compartida por el grupo: no es secreto
// (equivale a un nombre de usuario), así que puede ir en el código. La
// contraseña nunca se escribe aquí — la teclea el admin en loginAdmin() y la
// valida Firebase Authentication.
const ADMIN_EMAIL = 'admin@volea-beach-forever.web.app';

let isAdmin = false;
auth.onAuthStateChanged(user => {
  isAdmin = !!user;
  render();
});

function loginAdmin() {
  const pass = prompt('Introduce la contraseña de admin:');
  if (pass === null) return;
  auth.signInWithEmailAndPassword(ADMIN_EMAIL, pass).catch(err => {
    const mensaje = err.code === 'auth/too-many-requests'
      ? 'Demasiados intentos fallidos. Espera un poco y vuelve a intentarlo.'
      : 'Contraseña incorrecta.';
    alert(mensaje);
  });
  // onAuthStateChanged se dispara solo y llama a render(); no hace falta
  // actualizar isAdmin aquí ni en caso de éxito ni de error.
}

function logoutAdmin() {
  auth.signOut();
}

function emptyState() {
  return { listas: {}, torneos: {} };
}

function newEquipo(nombre) {
  return { id: uid(), nombre };
}

function emptyTorneo(datos) {
  return {
    id: uid(),
    nombre: datos.nombre,
    categoria: datos.categoria,
    fechaInicio: datos.fechaInicio,
    fechaFin: datos.fechaFin,
    puntosPorSet: datos.puntosPorSet || PUNTOS_POR_SET_DEFAULT,
    puntosMaximo: datos.puntosMaximo || PUNTOS_MAXIMO_DEFAULT,
    // Formato de las eliminatorias, independiente de la fase de grupos (p.ej.
    // grupos a 15 con tope 21, eliminatorias a 21 con tope 25).
    puntosPorSetEliminatoria: datos.puntosPorSetEliminatoria || PUNTOS_POR_SET_DEFAULT,
    puntosMaximoEliminatoria: datos.puntosMaximoEliminatoria || PUNTOS_MAXIMO_DEFAULT,
    numSets: datos.numSets || NUM_SETS_DEFAULT,
    numCampos: datos.numCampos || NUM_CAMPOS_DEFAULT,
    duracionPartidoMin: datos.duracionPartidoMin || DURACION_PARTIDO_DEFAULT,
    // Pausa para comer: hora del día ('HH:mm'), se aplica cada día que dure el torneo.
    // null = sin pausa configurada.
    comidaInicio: datos.comidaInicio || null,
    comidaFin: datos.comidaFin || null,
    equipos: datos.equipos,
    numGrupos: datos.numGrupos,
    numPartidosGrupo: datos.numPartidosGrupo,
    clasificadosPorGrupo: datos.clasificadosPorGrupo,
    // Torneos simultáneos: los que comparten bloqueId se juegan a la vez en los
    // mismos campos, alternando franjas. ordenBloque da un orden estable (las
    // claves de state.torneos son uid() y su orden de iteración no es fiable).
    bloqueId: datos.bloqueId || null,
    ordenBloque: datos.ordenBloque || 0,
    grupos: null,
    sorteoConfirmado: false,
    partidosGrupo: [],
    eliminatoria: null,
    creatorOwner: DEVICE_ID,
    historial: []
  };
}

function newRed(num, horaInicio = '', horaFin = '') {
  return {
    id: uid(),
    numero: num,
    horaInicio,
    horaFin,
    materiales: { balon: '', red: '', lineas: '' },
    jugadores: [],
    creatorOwner: DEVICE_ID
  };
}

// `sede` es la sede de la lista (ver SEDES). La de una sede con red fija
// (Echevarri) nace ya con su única red, porque no se pueden añadir más.
function emptyLista(sede) {
  const info = SEDES[sede] || SEDES[SEDE_DEFECTO];
  return {
    lugar: info.lugarDefecto,
    espera: [],
    redes: info.redFija ? [newRed(1)] : [],
    historial: []
  };
}

const HISTORIAL_MAX = 30;

function agregarHistorial(historial, texto) {
  const entradas = [...(historial || []), { ts: Date.now(), texto }];
  return entradas.slice(-HISTORIAL_MAX);
}

function todayStr() {
  const d = new Date();
  return formatDateKey(d);
}

function formatDateKey(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseDateKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}

// key puede ser una fecha o la clave de una lista (con sede): solo cuenta la fecha.
function formatFechaLarga(key) {
  const d = parseDateKey(fechaDeClave(key));
  const diasSemana = ['domingo','lunes','martes','miércoles','jueves','viernes','sábado'];
  return `${diasSemana[d.getDay()]}, ${d.getDate()} de ${MESES[d.getMonth()]}`;
}

// Para los avisos al grupo: "sábado, 31 de octubre · 🏖️ Playa".
function descripcionLista(clave) {
  const info = infoSede(clave);
  return `${formatFechaLarga(clave)} · ${info.icono} ${info.nombre}`;
}

const MESES_CORTOS = ['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'];

// fechaHora: 'YYYY-MM-DDTHH:mm' (valor de un <input type="datetime-local">)
function formatFechaHoraCorta(fechaHora) {
  if (!fechaHora) return '';
  const [fecha, hora] = fechaHora.split('T');
  const [y, m, d] = fecha.split('-').map(Number);
  return `${d} ${MESES_CORTOS[m - 1]} ${hora || ''}`.trim();
}

function formatRangoFechasTorneo(torneo) {
  return `${formatFechaHoraCorta(torneo.fechaInicio)} – ${formatFechaHoraCorta(torneo.fechaFin)}`;
}

function estadoTorneo(torneo) {
  const ahora = Date.now();
  const inicio = torneo.fechaInicio ? new Date(torneo.fechaInicio).getTime() : null;
  const fin = torneo.fechaFin ? new Date(torneo.fechaFin).getTime() : null;
  if (inicio != null && ahora < inicio) return 'Próximo';
  if (fin != null && ahora > fin) return 'Finalizado';
  return 'En curso';
}

function faseTorneo(torneo) {
  if (!torneo.grupos) return 'Sin sortear';
  if (!torneo.eliminatoria) return 'Fase de grupos';
  const final = torneo.eliminatoria.rondas[torneo.eliminatoria.rondas.length - 1];
  const acabado = final && final.partidos.every(p => p.ganadorId);
  return acabado ? 'Finalizado' : 'Eliminatorias';
}

// fecha: 'YYYY-MM-DD'. Compara solo la parte de fecha de fechaInicio/fechaFin
// ('YYYY-MM-DDTHH:mm'), así que la comparación lexicográfica de prefijos basta.
function torneosEnFecha(fecha) {
  return Object.values(state.torneos || {}).filter(t => {
    if (!t.fechaInicio || !t.fechaFin) return false;
    return fecha >= t.fechaInicio.slice(0, 10) && fecha <= t.fechaFin.slice(0, 10);
  });
}

function capitalizar(texto) {
  return texto ? texto.charAt(0).toUpperCase() + texto.slice(1) : '';
}

// Torneos que se juegan simultáneamente con éste (incluido él), en orden estable.
// Un torneo sin bloqueId es un bloque de uno solo.
function torneosDelBloque(torneo, torneos) {
  const todos = torneos || Object.values(state.torneos || {});
  if (!torneo.bloqueId) return [torneo];
  return todos
    .filter(t => t.bloqueId === torneo.bloqueId)
    .sort((a, b) => (a.ordenBloque || 0) - (b.ordenBloque || 0));
}

// En un bloque los torneos comparten nombre, así que hay que distinguirlos por categoría.
function nombreTorneo(torneo) {
  return torneo.bloqueId ? `${torneo.nombre} · ${capitalizar(torneo.categoria)}` : torneo.nombre;
}

// Símbolo distinto de null/undefined para poder devolver "no había nada que
// actualizar" (p.ej. alguien más borró ese torneo) sin que se confunda con
// un fallo real de guardado.
const NO_ENCONTRADO = Symbol('no-encontrado');

// Envuelve cualquier operación contra Firestore para que, si falla, se
// avise al momento en vez de perder el cambio en silencio (ver PR #31: un
// torneo "desaparecía" un día después porque el guardado había fallado sin
// que nadie se enterara). Todos los helpers de más abajo pasan por aquí.
async function guardarConAviso(fn) {
  try {
    return await fn();
  } catch (e) {
    console.error('Error guardando en Firestore', e);
    alert('⚠️ No se ha podido guardar el cambio (revisa la conexión). Vuelve a intentarlo; si se repite, avisa al admin.');
    return null;
  }
}

function esc(str) {
  const div = document.createElement('div');
  div.textContent = str == null ? '' : String(str);
  return div.innerHTML;
}

/* ---------- Aviso de WhatsApp ---------- */

function showNotify(mensaje) {
  notifyMessage = mensaje;
  render();
}

function closeNotify() {
  notifyMessage = null;
  render();
}

function copiarAlPortapapeles(texto) {
  const fallbackCopy = () => {
    const textarea = document.createElement('textarea');
    textarea.value = texto;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    try { document.execCommand('copy'); } catch (e) {}
    document.body.removeChild(textarea);
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(texto).catch(fallbackCopy);
  } else {
    fallbackCopy();
  }
}

function copyAndOpenWhatsapp() {
  if (!notifyMessage) return;
  const texto = notifyMessage;
  copiarAlPortapapeles(texto);
  window.open('https://wa.me/?text=' + encodeURIComponent(texto), '_blank');
  notifyMessage = null;
  render();
}

// Enlace directo a este torneo (ver getRutaTorneoId() en main.js): usa su
// propia ruta /t/<id>, NUNCA la ruta secreta actual (window.location.pathname
// podría ser RUTA_SECRETA si quien copia está navegando dentro de la app) -
// si no, el enlace compartido con gente externa se llevaría el secreto por
// delante y bastaría con borrar el "?..." para llegar al calendario.
function copiarEnlaceTorneo(torneoId) {
  const url = `${window.location.origin}/t/${encodeURIComponent(torneoId)}`;
  copiarAlPortapapeles(url);
  alert('Enlace del torneo copiado:\n' + url);
}

/* ---------- Navegacion ---------- */

function goToCalendar() {
  const today = new Date();
  view = { screen: 'calendar', calYear: today.getFullYear(), calMonth: today.getMonth() };
  try { history.replaceState(null, '', window.location.pathname); } catch (e) {}
  render();
}

// `fecha` es la clave de la lista (ver claveLista).
function openLista(fecha) {
  view = { screen: 'list', fecha };
  showHistorial = false;
  render();
}

// Toque en un día del calendario que tiene lista en las dos sedes: la celda
// está partida en diagonal (playa arriba a la izquierda, la otra abajo a la
// derecha) y se abre la sede de la mitad tocada.
function openListaDia(fecha, ev) {
  let sede = SEDES_ORDEN[0];
  try {
    const r = ev.currentTarget.getBoundingClientRect();
    const x = (ev.clientX - r.left) / r.width;
    const y = (ev.clientY - r.top) / r.height;
    if (x + y > 1) sede = SEDES_ORDEN[1];
  } catch (e) {
    // sin coordenadas: se abre la primera sede
  }
  openLista(claveLista(fecha, sede));
}

// Navegación dentro de la app: si ya se entró por el enlace directo de un
// torneo (/t/<id>, ver getRutaTorneoId en main.js), el selector de bloque
// puede saltar al torneo hermano sin volver a exponer la ruta secreta -
// se mantiene en /t/<id>. Si no, es navegación interna normal bajo la ruta
// secreta y se queda como estaba (?torneo=<id> sobre la ruta actual).
function openTorneo(torneoId) {
  view = { screen: 'torneo', torneoId };
  try {
    const destino = entradaPorEnlaceTorneo ? ('/t/' + encodeURIComponent(torneoId)) : ('?torneo=' + encodeURIComponent(torneoId));
    history.replaceState(null, '', destino);
  } catch (e) {}
  render();
}

function toggleHistorial() {
  showHistorial = !showHistorial;
  render();
}

function calPrevMonth() {
  let { calYear, calMonth } = view;
  calMonth -= 1;
  if (calMonth < 0) { calMonth = 11; calYear -= 1; }
  view = { ...view, calYear, calMonth };
  render();
}

function calNextMonth() {
  let { calYear, calMonth } = view;
  calMonth += 1;
  if (calMonth > 11) { calMonth = 0; calYear += 1; }
  view = { ...view, calYear, calMonth };
  render();
}

function openNewListModal() {
  newListData = { fecha: todayStr(), sede: SEDE_DEFECTO };
  showNewListModal = true;
  render();
}

function closeNewListModal() {
  showNewListModal = false;
  render();
}

// Cambiar de sede vuelve a pintar el modal: la fecha ya elegida se guarda
// aparte (newListData.fecha, ver el onchange del input) para no perderla.
function setNewListSede(sede) {
  const input = document.getElementById('new-list-date');
  if (input && input.value) newListData.fecha = input.value;
  newListData.sede = SEDES[sede] ? sede : SEDE_DEFECTO;
  render();
}

async function confirmNewList() {
  const input = document.getElementById('new-list-date');
  if (!input || !input.value) return;
  const fecha = claveLista(input.value, newListData.sede);
  const yaExistia = !!state.listas[fecha];
  const resultado = await crearLista(fecha); // crearLista no pisa si ya existía
  if (!resultado) return; // el guardado falló (ya se ha avisado); no navegar a una lista que no se ha creado
  showNewListModal = false;
  openLista(fecha);
  if (!yaExistia) {
    showNotify(`📅 Nueva lista creada para el ${descripcionLista(fecha)}. ¡Apuntaos! ${urlParaFecha(fecha)}`);
  }
}

