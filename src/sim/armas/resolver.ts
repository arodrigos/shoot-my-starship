import { crearProyectil, type EstadoProyectil } from "@/sim/fisica/proyectil";
import { MARGEN_SALIDA_U, simularVuelo, type BordeSalida, type PuntoSalida } from "@/sim/fisica/vuelo";
import { pasosDeMecha } from "@/sim/fisica/comportamientoExtendido";
import { velocidadDesdePotencia } from "@/sim/balistica/potencia";
import { dispersionPorPotenciaGrados } from "@/sim/balistica/dispersionPotencia";
import { siguienteAleatorio, type EstadoAleatorio } from "@/sim/aleatorio";
import type { Arma } from "@/sim/armas/tipos";
import { radioEfectoEnMundo } from "@/sim/armas/radioEfecto";
import { distanciaACasco } from "@/sim/naves/contacto";
import type { RegistroPlanetas } from "@/sim/gravedad/planetas";
import { resolverCaida } from "@/sim/terreno/caida";
import { esSolido, type Mascara } from "@/sim/terreno/mascara";
import { aplicarHuellaCapsula, aplicarHuellaCircular } from "@/sim/terreno/huella";
import { crearRastreadorImpactoNaves, type NavePosicion, type RastreadorImpactoNaves } from "@/sim/naves/impacto";
import type { IdNave } from "@/sim/partida/tipos";

const TOLERANCIA_ALCANCE_EMPUJE_PX = 1;

export interface PuntoDeImpacto {
  readonly x: number;
  readonly y: number;
  // impacto-naves (imp-1): la nave cuyo casco ha detenido el vuelo en este
  // punto exacto, si alguna -- undefined cuando el punto es una detonación
  // normal contra sólido, fuera de mundo o ápice de submuniciones.
  readonly impactoNave?: IdNave;
  // Velocidad del proyectil al detonar: da la dirección del empuje a la nave
  // golpeada. Ausente en los puntos que no vienen de un vuelo.
  readonly vx?: number;
  readonly vy?: number;
}

export interface SalidaDePantalla extends PuntoSalida {
  readonly borde: BordeSalida;
}

function salidaDeVuelo(borde: BordeSalida | null, punto: PuntoSalida | null): SalidaDePantalla | undefined {
  return borde && punto ? { borde, x: punto.x, y: punto.y } : undefined;
}

export interface ResultadoDisparo {
  readonly mascara: Mascara;
  readonly aleatorio: EstadoAleatorio;
  readonly fallo: boolean;
  readonly danioObjetivo: number;
  // Paralelo a puntosDeImpacto: el daño que aportó cada detonación, para que
  // avanzar() pueda emitir un evento "impacto" por punto sin recalcular la
  // caída de daño por distancia (Racimo de Tuppers detona en varios sitios y
  // cada uno ilumina su propio cráter).
  readonly danioPorPunto: readonly number[];
  readonly danioPropio: number;
  // impacto-naves (imp-5): daño por AUTOIMPACTO cuando la gravedad devuelve
  // el proyectil sobre el casco de quien dispara -- null cuando no ha
  // ocurrido. Deliberadamente SEPARADO de danioPropio (Despedida, autodaño
  // fijo garantizado por catálogo): son dos mecánicas distintas que pueden
  // darse a la vez sin pisarse (ver desviaciones).
  readonly impactoPropio: { readonly danio: number; readonly x: number; readonly y: number } | null;
  // Positivo = hacia +x. Solo lo produce el Gravitón (efecto "empuje").
  readonly desplazamientoObjetivoPx: number;
  readonly puntosDeImpacto: readonly PuntoDeImpacto[];
  // Altura de la superficie bajo el tirador en el momento del disparo: la
  // necesita avanzar() para situar el evento de autodaño de Despedida, que
  // no tiene su propio punto de impacto (la huella se aplica en el origen).
  readonly origenY: number;
  // grav-6 / render-espacio: true cuando simularVuelo ha agotado el
  // presupuesto de vuelo multipozo sin que el proyectil llegara a detenerse
  // (órbita estable). puntosDeImpacto viaja vacío en ese caso -- no hay
  // ningún punto real que impactar ni huella que aplicar.
  readonly proyectilPerdido: boolean;
  // salida-pantalla: null salvo que el disparo se haya perdido al salir del
  // encuadre; la cáscara lo usa para el aviso «¡Perdido!» junto a ese borde.
  readonly salida?: SalidaDePantalla | null;
  // armas-metrica: pasos de simulación (PASO_FIJO_MS cada uno) hasta la
  // PRIMERA detonación -- con más de un vuelo cuenta el primero (el primer
  // vuelo real, nunca un promedio inventado entre sub-proyectiles). Es lo
  // que permite medir "tiempo de vuelo medio" con el propio simulador en vez
  // de una fórmula balística aparte que ignoraría terreno y gravedad de N
  // cuerpos.
  readonly pasosVuelo: number;
}

// Altura del cañón sobre el punto de apoyo: la resta ia-personalidades
// también aplica antes de trazar, para que el punto de partida del vuelo
// simulado sea el mismo que el que usa un disparo real (ia-2, ia-4).
export const ALTURA_CANON_PX = 26;

export function clonarMascara(mascara: Mascara): Mascara {
  return { ancho: mascara.ancho, alto: mascara.alto, datos: new Uint8Array(mascara.datos) };
}

// Exportada para que ia-personalidades calcule el mismo origen/objetivo en
// altura que usará el disparo real, sin duplicar la lectura de la máscara.
export function alturaSuperficie(mascara: Mascara, x: number): number | null {
  const columna = Math.round(Math.min(mascara.ancho - 1, Math.max(0, x)));
  const resultado = resolverCaida(mascara, columna);
  return resultado.tipo === "reposo" ? resultado.y : null;
}

// Exportada porque ia-2 exige EXACTAMENTE la misma condición de parada para
// el trazado que descarta soluciones bloqueadas y para el disparo real: dos
// implementaciones que "deberían" coincidir es como se cuela el desajuste
// que el criterio quiere atrapar.
//
// Un tiro que sale por cualquier borde (arriba incluido) más el margen se pierde
// en ese punto: dejarlo volar fuera eran segundos de pantalla quieta. Todas las
// condiciones de parada comparten este corte para que núcleo, trazado de la IA
// y animador sigan coincidiendo.
export function detenerseEnSuelo(mascara: Mascara, ancho: number, alto: number) {
  return (p: EstadoProyectil): boolean => {
    if (p.y >= alto || p.y < -MARGEN_SALIDA_U || p.x < -MARGEN_SALIDA_U || p.x > ancho + MARGEN_SALIDA_U) {
      return true;
    }
    return esSolido(mascara, Math.round(p.x), Math.round(p.y));
  };
}

// armas-nuevas (arm-3, arm-8): variante de detenerseEnSuelo que, en vez de
// detonar en el primer píxel sólido, sigue contando distancia recorrida
// DENTRO del sólido hasta penetracionMaximaPx y detona al salir por el otro
// lado (o al agotar el presupuesto sin salir). `puntosPenetrados` acumula
// cada paso dado dentro del sólido -- es el rastro que luego se excava como
// túnel, aparte del cráter que aplicarHuellaDeArma pone en el punto final.
// Separada de detenerseEnSuelo (no una versión con parámetro por defecto)
// porque esta SÍ necesita devolver estado además del booleano de parada, y
// detenerseEnSuelo la reutiliza ia-2/control-apuntado con la forma exacta
// que ya tienen -- tocar su firma les rompería la comparación estricta.
function crearDetenerseConPenetracion(mascara: Mascara, ancho: number, alto: number, penetracionMaximaPx: number) {
  const puntosPenetrados: { x: number; y: number }[] = [];
  let dentroDeSolido = false;
  let distanciaEnSolidoPx = 0;
  let anteriorX: number | null = null;
  let anteriorY: number | null = null;

  const detenerse = (p: EstadoProyectil): boolean => {
    if (p.y >= alto || p.y < -MARGEN_SALIDA_U || p.x < -MARGEN_SALIDA_U || p.x > ancho + MARGEN_SALIDA_U) {
      return true;
    }
    const solido = esSolido(mascara, Math.round(p.x), Math.round(p.y));
    const pasoPx = anteriorX === null ? 0 : Math.hypot(p.x - anteriorX, p.y - anteriorY!);
    anteriorX = p.x;
    anteriorY = p.y;

    if (!solido) {
      // Si venía de dentro del sólido, esto es "salir por el otro lado":
      // detona aquí, en aire, con el túnel ya recorrido detrás.
      return dentroDeSolido;
    }

    if (!dentroDeSolido) {
      dentroDeSolido = true;
      distanciaEnSolidoPx = 0;
    } else {
      distanciaEnSolidoPx += pasoPx;
    }
    puntosPenetrados.push({ x: p.x, y: p.y });
    return distanciaEnSolidoPx >= penetracionMaximaPx;
  };

  return { detenerse, puntosPenetrados };
}

// cat-2: condición de parada del haz láser. A diferencia del túnel de la
// Barrena (detona al SALIR de la roca), el haz sigue su línea recta tras
// cruzar roca fina y puede dañar un casco que haya detrás; solo se detiene
// cuando la roca recorrida suma `penetracionMaximaPx`.
function crearDetenerseHaz(mascara: Mascara, ancho: number, alto: number, penetracionMaximaPx: number) {
  let distanciaEnSolidoPx = 0;
  let anterior: EstadoProyectil | null = null;
  return (p: EstadoProyectil): boolean => {
    if (p.y >= alto || p.y < -MARGEN_SALIDA_U || p.x < -MARGEN_SALIDA_U || p.x > ancho + MARGEN_SALIDA_U) return true;
    // El paso de integración puede ser de decenas de píxeles: se recorre el
    // segmento de 1 en 1 para medir la roca realmente cruzada, no el paso.
    if (anterior !== null) {
      const largo = Math.hypot(p.x - anterior.x, p.y - anterior.y);
      const muestras = Math.max(1, Math.ceil(largo));
      for (let i = 1; i <= muestras; i++) {
        const t = i / muestras;
        if (esSolido(mascara, Math.round(anterior.x + (p.x - anterior.x) * t), Math.round(anterior.y + (p.y - anterior.y) * t))) {
          distanciaEnSolidoPx += largo / muestras;
        }
      }
    } else if (esSolido(mascara, Math.round(p.x), Math.round(p.y))) {
      distanciaEnSolidoPx += 1;
    }
    anterior = { ...p };
    return distanciaEnSolidoPx >= penetracionMaximaPx;
  };
}

// vuelo-extensible (vex-1, vex-2, vex-4): variante de detenerseEnSuelo para
// el arma "mecha" (granada de espoleta) -- fuerza la parada cuando el
// contador de PASOS DE SIMULACIÓN alcanza pasosHastaDetonar, tanto si el
// contacto con sólido o casco ya paró antes como si no: la granada detona
// en el aire si el temporizador gana, y en tierra/casco si el contacto
// llega primero. `detenerse` se llama una vez por posición candidata ANTES
// de integrar el siguiente paso (mismo orden que el bucle de simularVuelo),
// así que la primera llamada ve 0 pasos dados: se detona cuando el número
// de pasos YA INTEGRADOS alcanza pasosHastaDetonar, nunca antes ni un paso
// tarde. Mismo patrón de cierre con estado propio que
// crearDetenerseConPenetracion, exportada para que el animador del cliente
// (vex-2) construya la MISMA condición en vez de temporizar por su cuenta.
export function crearDetenerseConMecha(detenerseBase: (p: EstadoProyectil) => boolean, pasosHastaDetonar: number) {
  let llamadas = 0;
  return (p: EstadoProyectil): boolean => {
    if (detenerseBase(p)) {
      return true;
    }
    llamadas++;
    return llamadas > pasosHastaDetonar;
  };
}

// La Pelota de Chatarra (comportamiento "rodante"): tras el primer contacto,
// camina columna a columna hacia el lado más bajo hasta distanciaMaximaPx o
// hasta encontrar un hueco (una caída brusca -- un cráter ya existente, o el
// final del soporte), que es donde detona. Es terreno, no física de
// proyectil, así que no reutiliza integrarPasoProyectil: es un recorrido
// discreto sobre la máscara.
function resolverRodadura(mascara: Mascara, xInicial: number, yInicial: number, distanciaMaximaPx: number, pasoPx: number): PuntoDeImpacto {
  const alturaEn = (x: number): number => alturaSuperficie(mascara, x) ?? Number.POSITIVE_INFINITY;
  // ia-autodanio: yInicial es el punto de contacto REAL del proyectil
  // (detenerseEnSuelo también para en el borde del mapa, sin suelo sólido
  // debajo -- ahí alturaSuperficie no encuentra nada en toda la columna y
  // devolvía Infinity, haciendo rodar la bola hacia un punto de impacto
  // también infinito). Si no hay un contacto real que rodar, se detona donde
  // cayó, sin intentar rodar sobre un suelo que no existe.
  if (!Number.isFinite(yInicial)) {
    return { x: xInicial, y: yInicial };
  }
  const yIzquierda = alturaEn(xInicial - pasoPx);
  const yDerecha = alturaEn(xInicial + pasoPx);

  // "y" mayor es más abajo en pantalla: rueda hacia el lado con mayor y.
  let direccion = 0;
  if (yDerecha > yIzquierda) direccion = 1;
  else if (yIzquierda > yDerecha) direccion = -1;

  if (direccion === 0) {
    return { x: xInicial, y: yInicial };
  }

  let xActual = xInicial;
  let yActual = yInicial;
  let recorridoPx = 0;

  while (recorridoPx < distanciaMaximaPx) {
    const xSiguiente = xActual + direccion * pasoPx;
    if (xSiguiente < 0 || xSiguiente >= mascara.ancho) {
      break;
    }
    const ySiguiente = alturaEn(xSiguiente);
    xActual = xSiguiente;
    recorridoPx += pasoPx;
    // Hueco: una caída mucho mayor que el paso es un cráter o el final del
    // soporte, no una simple pendiente -- ahí se para y detona.
    if (!Number.isFinite(ySiguiente) || ySiguiente - yActual > pasoPx * 3) {
      yActual = Number.isFinite(ySiguiente) ? ySiguiente : yActual;
      break;
    }
    yActual = ySiguiente;
  }

  return { x: xActual, y: yActual };
}

// El Racimo de Tuppers (comportamiento "submuniciones"): vuela como cualquier
// otro disparo hasta su punto de impacto P y ahí se abre en tres perdigones en
// fila, perpendicular al rumbo, bien separados: ya no es un impacto de área
// más, sino tres cráteres pequeños con roca entre ellos.
// `planetas`, igual que en simularVuelo, es opcional y aditivo (nucleo-
// gravedad): el portador vuela con el mismo tirón de N cuerpos que cualquier
// disparo (grav-4, congelada hasta que el turno cierra en avanzar()).

// Radio del cráter de cada perdigón (huella del Racimo en el catálogo).
export const RADIO_SUBMUNICION = 17;
// Distancia entre perdigones consecutivos medida sobre el eje perpendicular al
// rumbo. Mayor que dos radios de cráter, así que nunca se solapan.
export const SEPARACION_PERDIGON_U = 70;

interface EntornoPerdigones {
  readonly mascara: Mascara;
  readonly ancho: number;
  readonly alto: number;
}

// Primer sólido a lo largo del rumbo, desde SEPARACION_PERDIGON_U antes hasta
// SEPARACION_PERDIGON_U después del punto nominal. Sin sólido, el punto
// nominal: el perdigón detona en el aire.
function ajustarASuperficie(
  nominal: { readonly x: number; readonly y: number },
  rumbo: { readonly x: number; readonly y: number },
  entorno: EntornoPerdigones,
): { readonly x: number; readonly y: number } {
  for (let d = -SEPARACION_PERDIGON_U; d <= SEPARACION_PERDIGON_U; d += 1) {
    const x = nominal.x + rumbo.x * d;
    const y = nominal.y + rumbo.y * d;
    if (x < 0 || x >= entorno.ancho || y < 0 || y >= entorno.alto) continue;
    if (esSolido(entorno.mascara, Math.round(x), Math.round(y))) return { x, y };
  }
  return nominal;
}

// Centro más un perdigón a cada lado, orientados con el rumbo del portador al
// detonar. Determinista y sin EstadoAleatorio. Con `entorno`, los laterales se
// pegan a la superficie y los que caen fuera del mundo se descartan.
export function patronPerdigones(
  p: EstadoProyectil,
  cantidad: number,
  entorno?: EntornoPerdigones,
): readonly { readonly x: number; readonly y: number }[] {
  const modulo = Math.hypot(p.vx, p.vy);
  const rumbo = modulo > 0 ? { x: p.vx / modulo, y: p.vy / modulo } : { x: 1, y: 0 };
  const perpendicular = { x: -rumbo.y, y: rumbo.x };
  const puntos: { x: number; y: number }[] = [{ x: p.x, y: p.y }];
  for (let i = 1; i < cantidad; i++) {
    const lado = i % 2 === 1 ? -1 : 1;
    const orden = Math.ceil(i / 2);
    const nominal = {
      x: p.x + perpendicular.x * lado * orden * SEPARACION_PERDIGON_U,
      y: p.y + perpendicular.y * lado * orden * SEPARACION_PERDIGON_U,
    };
    if (!entorno) {
      puntos.push(nominal);
      continue;
    }
    const ajustado = ajustarASuperficie(nominal, rumbo, entorno);
    if (ajustado.x < 0 || ajustado.x >= entorno.ancho || ajustado.y < 0 || ajustado.y >= entorno.alto) continue;
    puntos.push({ x: ajustado.x, y: ajustado.y });
  }
  return puntos;
}

// Una nave recibe el daño del perdigón más fuerte que la alcanza, nunca la
// suma: el resto de perdigones quedan a 0. Para el resto de armas devuelve la
// lista tal cual.
export function limitarDanioCombinado(arma: Arma, danios: readonly number[]): number[] {
  if (arma.comportamiento.tipo !== "submuniciones") return [...danios];
  const maximo = Math.max(0, ...danios);
  let usado = false;
  return danios.map((danio) => {
    if (usado || danio !== maximo) return 0;
    usado = true;
    return danio;
  });
}

interface ResultadoPuntosDeImpacto {
  readonly puntos: readonly PuntoDeImpacto[];
  readonly perdido: boolean;
  // salida-pantalla: borde y punto por los que se perdió el disparo; ausente
  // cuando no hay pérdida o se debe a la órbita sin fin.
  readonly salida?: SalidaDePantalla;
  // armas-nuevas (arm-3): rastro dejado dentro de un sólido por un arma con
  // penetracionPx, aparte de los puntos de impacto que reciben daño -- ver
  // crearDetenerseConPenetracion. Ausente en el resto del catálogo.
  readonly puntosPenetrados?: readonly { readonly x: number; readonly y: number }[];
  // armas-metrica: ver el comentario de ResultadoDisparo.pasosVuelo. Mismo
  // criterio de agregación: el primer vuelo real (el ápice en
  // submuniciones, el primer proyectil del abanico en ráfaga).
  readonly pasos: number;
  // vuelo-extensible (vex-3): estado del PRNG hilvanado tras este disparo --
  // idéntico al recibido en cualquier arma que no sea "erratico" (no
  // consume tiradas de vuelo), y avanzado tras cada perturbación consumida
  // en las que sí lo son. resolverDisparo lo usa para el aleatorio final del
  // ResultadoDisparo completo.
  readonly aleatorio: EstadoAleatorio;
}

function resolverSubmuniciones(
  inicial: EstadoProyectil,
  gravedad: number,
  deriva: number,
  mascara: Mascara,
  ancho: number,
  alto: number,
  cantidad: number,
  planetas?: RegistroPlanetas,
  rastreadorNaves?: RastreadorImpactoNaves,
): Omit<ResultadoPuntosDeImpacto, "aleatorio"> {
  const detenerse = detenerseEnSuelo(mascara, ancho, alto);
  const { proyectil, pasos, perdido, bordeSalida, puntoSalida, impactoNave } = simularVuelo(inicial, gravedad, deriva, detenerse, {
    planetas,
    rastreadorNaves,
    encuadre: { ancho, alto },
  });
  // Un portador perdido (fuera de pantalla u órbita sin fin) no detona: ni
  // perdigones ni daño.
  if (perdido) {
    return { puntos: [], perdido: true, pasos, salida: salidaDeVuelo(bordeSalida, puntoSalida) };
  }
  // Todos los perdigones llevan la velocidad del portador (empuje) y el
  // casco que detuvo el vuelo, si lo hubo.
  const puntos = patronPerdigones(proyectil, cantidad, { mascara, ancho, alto }).map((posicion) => ({
    x: posicion.x,
    y: posicion.y,
    impactoNave: impactoNave?.nave,
    vx: proyectil.vx,
    vy: proyectil.vy,
  }));
  return { puntos, perdido: false, pasos };
}

// Un punto está "anclado" si cae dentro del mundo y toca roca en su entorno
// inmediato: la parada contra sólido deja el proyectil en la superficie, cuyo
// píxel exacto puede ser aire, así que se sondea un entorno corto.
const SONDA_ANCLAJE_PX = 3;
function estaAnclado(mascara: Mascara, x: number, y: number, ancho: number, alto: number): boolean {
  if (x < 0 || x >= ancho || y < 0 || y >= alto) return false;
  const desplazamientos: readonly (readonly [number, number])[] = [
    [0, 0],
    [SONDA_ANCLAJE_PX, 0],
    [-SONDA_ANCLAJE_PX, 0],
    [0, SONDA_ANCLAJE_PX],
    [0, -SONDA_ANCLAJE_PX],
  ];
  return desplazamientos.some(([dx, dy]) => esSolido(mascara, Math.round(x + dx), Math.round(y + dy)));
}

// Un único vuelo con el comportamiento del arma (impacto-simple, rodante,
// submuniciones o instantáneo) y, si declara penetracionPx, el rastro de
// túnel que deja. La ráfaga (resolverPuntosDeImpacto) llama a esto una vez
// por proyectil del abanico -- nunca al revés -- para que "cuántos vuelan"
// sea ortogonal a "cómo vuela cada uno".
function resolverUnDisparo(
  arma: Arma,
  inicial: EstadoProyectil,
  gravedad: number,
  deriva: number,
  mascara: Mascara,
  ancho: number,
  alto: number,
  aleatorio: EstadoAleatorio,
  planetas?: RegistroPlanetas,
  rastreadorNaves?: RastreadorImpactoNaves,
): ResultadoPuntosDeImpacto {
  if (arma.comportamiento.tipo === "submuniciones") {
    // Ninguna variante de vuelo-extensible consume el PRNG de vuelo aquí:
    // "submuniciones" ya ocupa el eje de comportamiento del arma (una
    // declara UNO de los siete tipos, nunca dos a la vez), así que el
    // estado del PRNG que entra sale intacto.
    const resultado = resolverSubmuniciones(
      inicial,
      gravedad,
      deriva,
      mascara,
      ancho,
      alto,
      arma.comportamiento.cantidad,
      planetas,
      rastreadorNaves,
    );
    return { ...resultado, aleatorio };
  }

  if (arma.comportamiento.tipo === "instantaneo") {
    // armas-nuevas (arm-4): gravedad y deriva forzadas a 0, sin planetas --
    // "inmune a la gravedad" es, literalmente, no dársela a integrarPasoProyectil.
    // Sigue siendo la MISMA simularVuelo (mismo oráculo de vuelo) y el mismo
    // rastreadorNaves que cualquier otra arma (arm-8): el casco corta igual.
    //
    // arm-6: detenerseEnSuelo por sí sola solo vigila el borde inferior y los
    // laterales (y >= alto, x fuera de [0, ancho)) porque cualquier OTRA arma
    // tiene gravedad real que acaba devolviéndola a tierra. El láser es la
    // única que vuela en línea recta con gravedad 0 de verdad: apuntado hacia
    // arriba y sin nada sólido en el camino, puede escapar por el borde
    // superior sin que ninguna de esas condiciones se cumpla nunca, y
    // simularVuelo agota sus 100.000 pasos y lanza en vez de perder el tiro.
    // Se añade aquí, solo para el instantáneo, el borde que le falta.
    // cat-2: con penetracionPx el haz atraviesa hasta esa cantidad de roca
    // ACUMULADA y sigue: solo detona dentro de la roca cuando la agota (si no,
    // en el primer casco, sólido que no puede cruzar, o el borde).
    const penetracionHaz = arma.penetracionPx ?? 0;
    const detenerseSuelo = penetracionHaz > 0 ? crearDetenerseHaz(mascara, ancho, alto, penetracionHaz) : detenerseEnSuelo(mascara, ancho, alto);
    const detenerse = (p: EstadoProyectil): boolean => p.y < 0 || detenerseSuelo(p);
    const { proyectil, pasos, perdido, impactoNave, bordeSalida, puntoSalida } = simularVuelo(inicial, 0, 0, detenerse, { rastreadorNaves, encuadre: { ancho, alto } });
    if (perdido) {
      return { puntos: [], perdido: true, aleatorio, pasos, salida: salidaDeVuelo(bordeSalida, puntoSalida) };
    }
    return {
      puntos: [{ x: proyectil.x, y: proyectil.y, impactoNave: impactoNave?.nave, vx: proyectil.vx, vy: proyectil.vy }],
      perdido: false,
      aleatorio,
      pasos,
    };
  }

  if (arma.comportamiento.tipo === "erratico") {
    // vex-1/vex-3: mosca -- perturbación por paso hilvanada al PRNG del
    // disparo, disfrazada de deriva/gravedad extra (ver
    // comportamientoExtendido.ts). Detiene igual que cualquier arma sin
    // penetración: primer sólido, borde de mundo o casco.
    const detenerse = detenerseEnSuelo(mascara, ancho, alto);
    const { proyectil, pasos, perdido, impactoNave, aleatorioFinal, bordeSalida, puntoSalida } = simularVuelo(inicial, gravedad, deriva, detenerse, {
      planetas,
      rastreadorNaves,
      perturbacion: { magnitudPxS2: arma.comportamiento.magnitudPxS2, aleatorio },
    });
    const aleatorioTrasVuelo = aleatorioFinal ?? aleatorio;
    if (perdido) {
      return { puntos: [], perdido: true, aleatorio: aleatorioTrasVuelo, pasos, salida: salidaDeVuelo(bordeSalida, puntoSalida) };
    }
    return {
      puntos: [{ x: proyectil.x, y: proyectil.y, impactoNave: impactoNave?.nave, vx: proyectil.vx, vy: proyectil.vy }],
      perdido: false,
      aleatorio: aleatorioTrasVuelo,
      pasos,
    };
  }

  if (arma.comportamiento.tipo === "mecha") {
    // vex-1/vex-4: granada de espoleta -- detona al primer contacto O al
    // agotar pasosHastaDetonar, lo que llegue antes; ambos se resuelven
    // dentro de esta misma llamada síncrona, así que no queda ningún
    // proyectil pendiente al terminar el turno.
    const detenerseBase = detenerseEnSuelo(mascara, ancho, alto);
    const detenerse = crearDetenerseConMecha(detenerseBase, pasosDeMecha(arma.comportamiento.segundosHastaDetonar));
    const { proyectil, pasos, perdido, impactoNave, bordeSalida, puntoSalida } = simularVuelo(inicial, gravedad, deriva, detenerse, { planetas, rastreadorNaves, encuadre: { ancho, alto } });
    if (perdido) {
      return { puntos: [], perdido: true, aleatorio, pasos, salida: salidaDeVuelo(bordeSalida, puntoSalida) };
    }
    return {
      puntos: [{ x: proyectil.x, y: proyectil.y, impactoNave: impactoNave?.nave, vx: proyectil.vx, vy: proyectil.vy }],
      perdido: false,
      aleatorio,
      pasos,
    };
  }

  if (arma.comportamiento.tipo === "adherente-con-mecha") {
    // arma-mina-adherente (min-1): comparte parada de VUELO con
    // impacto-simple (primer sólido o casco, detenerseEnSuelo) -- la
    // adherencia en sí es pintura del cliente (esComportamientoAdherente),
    // no física nueva. Lo que SÍ cambia aquí: a diferencia del resto del
    // catálogo, para quien "perdido en órbita multipozo" es un resultado
    // legítimo (grav-6), la mina nunca puede dejar un turno sin resultado --
    // si se agota el presupuesto de vuelo sin que detenerse se cumpliera
    // nunca, detona igualmente en la última posición conocida del proyectil
    // en vez de declararse perdida. Corrige la suposición original de
    // vuelo-extensible (ver desviaciones en el entregable): "sin rama nueva"
    // era cierto para la física de vuelo, no para este caso límite.
    const detenerse = detenerseEnSuelo(mascara, ancho, alto);
    const { proyectil, pasos, impactoNave, bordeSalida, puntoSalida } = simularVuelo(inicial, gravedad, deriva, detenerse, { planetas, rastreadorNaves, encuadre: { ancho, alto } });
    // cat-4: el gancho solo se ancla a roca de planeta o a un casco. En el
    // borde del mundo (o si el presupuesto de vuelo se agota en el vacío) se
    // pierde sin efecto: ni daño ni cambio en la máscara.
    if (!impactoNave && !estaAnclado(mascara, proyectil.x, proyectil.y, ancho, alto)) {
      // Por abajo el vuelo se detiene en el fondo del mundo (detenerseEnSuelo)
      // antes de cruzar el margen, así que simularVuelo no informa del borde:
      // sin él no hay «¡Perdido!» y la cáscara dejaba el gancho pegado.
      const salida =
        salidaDeVuelo(bordeSalida, puntoSalida) ?? (proyectil.y >= alto ? { borde: "abajo" as const, x: proyectil.x, y: alto } : undefined);
      return { puntos: [], perdido: true, aleatorio, pasos, salida };
    }
    return {
      puntos: [{ x: proyectil.x, y: proyectil.y, impactoNave: impactoNave?.nave, vx: proyectil.vx, vy: proyectil.vy }],
      perdido: false,
      aleatorio,
      pasos,
    };
  }

  const penetracionMaximaPx = arma.penetracionPx ?? 0;
  const tracker = penetracionMaximaPx > 0 ? crearDetenerseConPenetracion(mascara, ancho, alto, penetracionMaximaPx) : null;
  const detenerse = tracker ? tracker.detenerse : detenerseEnSuelo(mascara, ancho, alto);

  const { proyectil, pasos, perdido, impactoNave, bordeSalida, puntoSalida } = simularVuelo(inicial, gravedad, deriva, detenerse, { planetas, rastreadorNaves, encuadre: { ancho, alto } });
  if (perdido) {
    return { puntos: [], perdido: true, aleatorio, pasos, salida: salidaDeVuelo(bordeSalida, puntoSalida) };
  }

  // impacto-naves: la rodadura es terreno, no física de proyectil -- un
  // casco impactado detona ahí mismo y nunca rueda (el corolario del diseño:
  // "la penetración atraviesa sólido pero nunca un casco, que siempre
  // detona" aplica igual de fuerte a la rodadura).
  if (arma.comportamiento.tipo === "rodante" && !impactoNave) {
    const punto = { ...resolverRodadura(mascara, proyectil.x, proyectil.y, arma.comportamiento.distanciaMaximaPx, arma.comportamiento.pasoPx), vx: proyectil.vx, vy: proyectil.vy };
    return { puntos: [punto], perdido: false, aleatorio, pasos };
  }

  // Resto del catálogo ("impacto-simple", rodante con casco, penetración):
  // la caída genérica, sin rama propia. "adherente-con-mecha" (la mina) ya
  // se resolvió arriba, antes de este punto -- ver el comentario de esa rama.
  return {
    puntos: [{ x: proyectil.x, y: proyectil.y, impactoNave: impactoNave?.nave, vx: proyectil.vx, vy: proyectil.vy }],
    perdido: false,
    puntosPenetrados: tracker?.puntosPenetrados,
    aleatorio,
    pasos,
  };
}

// armas-nuevas (arm-5): la ráfaga -- un abanico de `cantidad` proyectiles
// idénticos, repartidos simétricamente en aperturaGrados alrededor del
// ángulo de disparo real (ya con la dispersión de arm-5 aplicada encima).
// Ausente o cantidad <= 1 es el disparo único de siempre, sin coste extra.
function resolverPuntosDeImpacto(
  arma: Arma,
  inicial: EstadoProyectil,
  gravedad: number,
  deriva: number,
  mascara: Mascara,
  ancho: number,
  alto: number,
  aleatorio: EstadoAleatorio,
  planetas?: RegistroPlanetas,
  rastreadorNaves?: RastreadorImpactoNaves,
): ResultadoPuntosDeImpacto {
  const rafaga = arma.disparosSimultaneos;
  if (!rafaga || rafaga.cantidad <= 1) {
    return resolverUnDisparo(arma, inicial, gravedad, deriva, mascara, ancho, alto, aleatorio, planetas, rastreadorNaves);
  }

  const velocidad = Math.hypot(inicial.vx, inicial.vy);
  const anguloBaseRad = Math.atan2(-inicial.vy, inicial.vx);
  const puntos: PuntoDeImpacto[] = [];
  const puntosPenetrados: { x: number; y: number }[] = [];
  let algunoLlego = false;
  let salida: SalidaDePantalla | undefined;
  // armas-metrica: pasos del PRIMER proyectil del abanico -- mismo criterio:
  // el primer vuelo real dispara el reloj del disparo entero.
  let pasosPrimerProyectil = 0;
  // vex-3: cada proyectil del abanico hilvana el PRNG desde donde lo dejó
  // el anterior -- mismo patrón que ya usa submuniciones al hilvanar el
  // ESTADO de simulación entre sub-proyectiles, aplicado aquí al PRNG.
  let aleatorioActual = aleatorio;

  for (let i = 0; i < rafaga.cantidad; i++) {
    const offsetGrados = (i - (rafaga.cantidad - 1) / 2) * (rafaga.aperturaGrados / Math.max(1, rafaga.cantidad - 1));
    const anguloRad = anguloBaseRad + (offsetGrados * Math.PI) / 180;
    const subInicial: EstadoProyectil = {
      x: inicial.x,
      y: inicial.y,
      vx: velocidad * Math.cos(anguloRad),
      vy: -velocidad * Math.sin(anguloRad),
    };
    const resultado = resolverUnDisparo(arma, subInicial, gravedad, deriva, mascara, ancho, alto, aleatorioActual, planetas, rastreadorNaves);
    aleatorioActual = resultado.aleatorio;
    if (i === 0) {
      pasosPrimerProyectil = resultado.pasos;
    }
    // Igual que en submuniciones: una flecha perdida en órbita no invalida
    // el resto del abanico, que sigue contando si alguna aterriza.
    if (!resultado.perdido) {
      algunoLlego = true;
      puntos.push(...resultado.puntos);
      if (resultado.puntosPenetrados) {
        puntosPenetrados.push(...resultado.puntosPenetrados);
      }
    }
    if (!salida && resultado.salida) {
      salida = resultado.salida;
    }
  }

  return {
    puntos,
    perdido: !algunoLlego,
    salida: algunoLlego ? undefined : salida,
    puntosPenetrados: puntosPenetrados.length > 0 ? puntosPenetrados : undefined,
    aleatorio: aleatorioActual,
    pasos: pasosPrimerProyectil,
  };
}

// Ráfaga secuencial: cada vuelo se simula sobre la máscara que dejó el
// anterior (la huella de cada punto se aplica antes de lanzar el siguiente) y
// con un rastreador de casco nuevo, porque la gracia del casco propio es
// estado de UN vuelo. Un vuelo perdido no invalida los demás.
function resolverRafagaSecuencial(
  arma: Arma,
  factoresPotencia: readonly number[],
  params: ParametrosResolverDisparo,
  origenX: number,
  origenCanonY: number,
  anguloRad: number,
  aleatorio: EstadoAleatorio,
): ResultadoPuntosDeImpacto {
  let mascara = params.mascara;
  let clonada = false;
  const puntos: PuntoDeImpacto[] = [];
  let salida: SalidaDePantalla | undefined;
  let pasosPrimero = 0;
  let algunoLlego = false;
  factoresPotencia.forEach((factor, i) => {
    const v = velocidadDesdePotencia(params.potencia * factor);
    const inicial = crearProyectil(origenX, origenCanonY, v * Math.cos(anguloRad), -v * Math.sin(anguloRad));
    const rastreador =
      params.naves && params.tiradorId !== undefined ? crearRastreadorImpactoNaves(params.naves, params.tiradorId) : undefined;
    const r = resolverUnDisparo(arma, inicial, params.gravedad, params.deriva, mascara, params.ancho, params.alto, aleatorio, params.planetas, rastreador);
    if (i === 0) pasosPrimero = r.pasos;
    if (r.perdido) {
      salida = salida ?? r.salida;
      return;
    }
    algunoLlego = true;
    puntos.push(...r.puntos);
    if (!clonada) {
      mascara = clonarMascara(mascara);
      clonada = true;
    }
    for (const punto of r.puntos) aplicarHuellaDeArma(mascara, arma, punto);
  });
  return { puntos, perdido: !algunoLlego, salida: algunoLlego ? undefined : salida, aleatorio, pasos: pasosPrimero };
}

export function aplicarHuellaDeArma(mascara: Mascara, arma: Arma, punto: PuntoDeImpacto): void {
  if (arma.huella.tipo === "circular") {
    aplicarHuellaCircular(mascara, punto.x, punto.y, arma.huella.radio, arma.huella.signo);
  } else if (arma.huella.tipo === "capsula") {
    aplicarHuellaCapsula(mascara, punto.x, punto.y, arma.huella.medioLargoPx, arma.huella.radio, arma.huella.signo);
  }
  // "ninguna": el Gravitón no toca la máscara.
}

export function danioPorDistancia(radioEfectoPx: number, danioMaximo: number, distancia: number): number {
  if (radioEfectoPx <= 0 || distancia >= radioEfectoPx) {
    return 0;
  }
  return Math.round(danioMaximo * (1 - distancia / radioEfectoPx));
}

export interface ParametrosResolverDisparo {
  readonly mascara: Mascara;
  readonly gravedad: number;
  readonly deriva: number;
  readonly aleatorio: EstadoAleatorio;
  readonly arma: Arma;
  readonly origenX: number;
  // Opcional y aditivo (render-espacio, nav-1): con una nave flotando entre
  // planetas ya no hay ninguna columna de terreno bajo ella de la que
  // derivar la altura -- si se recibe, se usa tal cual; si no (todo llamante
  // anterior a este bloque, terreno de suelo plano de siempre), se sigue
  // derivando con alturaSuperficie exactamente como antes.
  readonly origenY?: number;
  readonly anguloGrados: number;
  readonly potencia: number;
  readonly objetivoX: number;
  // impacto-naves (imp-3): obligatoria -- el daño se mide en distancia
  // EUCLÍDEA 2D al punto de detonación, nunca solo en X (herencia del suelo
  // plano de siempre, donde toda nave estaba a la misma altura). No tiene
  // valor por defecto razonable: un llamante que la omita mediría mal a
  // propósito.
  readonly objetivoY: number;
  // Nave objetivo, para medir el daño contra su silueta visible y no contra
  // su centro. Si falta, se busca en `naves` la que está en (objetivoX,
  // objetivoY); sin ninguna de las dos, se mide al centro como siempre.
  readonly objetivoId?: IdNave;
  readonly ancho: number;
  readonly alto: number;
  readonly planetas?: RegistroPlanetas;
  // impacto-naves: opcionales y aditivos -- sin ellos (todo llamante de
  // antes de este bloque), ninguna nave detiene el vuelo, exactamente el
  // comportamiento de siempre. Con ambos, el vuelo se detiene en el primer
  // casco vivo que corta, incluido el propio (tras su gracia).
  readonly naves?: readonly NavePosicion[];
  readonly tiradorId?: IdNave;
  // potencia-dispersion (pot-1): false por defecto a propósito -- este
  // mismo resolutor es también EL oráculo de toda exploración de la IA
  // (barridoRejilla, busquedaMultipozo) y de medir:armas, que reutilizan
  // deliberadamente el MISMO EstadoAleatorio sin hilvanar entre llamadas
  // para comparar candidatos de forma determinista entre sí (ver el
  // comentario de `volar` en busquedaMultipozo.ts). Si la dispersión
  // universal se aplicara siempre, cada punto de esas rejillas de
  // exploración recibiría un desvío fijo no cero, desplazando geometrías ya
  // calibradas (medido: rompe la precondición de ia-autodanio-1 y aplana
  // por completo las bandas de ia-punteria-3). Se activa explícitamente
  // solo donde un disparo se resuelve DE VERDAD (avanzar.ts) o donde la IA
  // muestrea el riesgo a propósito (busquedaMultipozo.ts, fase 2c).
  readonly incluirDispersionPotencia?: boolean;
}

// Resuelve un disparo de principio a fin: vuelo (con el comportamiento del
// arma), tirada de fiabilidad, huella en el terreno y efecto sobre la nave.
// Es el único punto donde el catálogo declarativo se convierte en cambios de
// estado -- avanzar() no conoce ningún id de arma, solo llama aquí.
export function resolverDisparo(params: ParametrosResolverDisparo): ResultadoDisparo {
  const { arma } = params;
  // Copia perezosa: el vuelo solo lee la máscara. Avanzar() resuelve miles de
  // disparos de comprobación por turno (destino del desplazamiento, viabilidad)
  // y clonar 1,9 MB en cada uno bloqueaba el trabajador más de 30 s.
  let mascara = params.mascara;

  let aleatorio = params.aleatorio;
  let fallo = false;
  if (arma.fiabilidad < 1) {
    const paso = siguienteAleatorio(aleatorio);
    aleatorio = paso.estado;
    fallo = paso.valor >= arma.fiabilidad;
  }

  // armas-nuevas (arm-5): dispersión angular, un segundo giro del MISMO
  // EstadoAleatorio hilvanado -- nunca el azar no determinista del lenguaje
  // (nucleo-4, scripts/comprobar-sin-math-random.mjs). Sin dispersionGrados
  // (o en 0) no se consume tirada, para no desplazar el estado que ya
  // asumen los tests de armas sin este eje.
  let anguloEfectivoGrados = params.anguloGrados;
  if (arma.dispersionGrados) {
    const paso = siguienteAleatorio(aleatorio);
    aleatorio = paso.estado;
    anguloEfectivoGrados += (paso.valor * 2 - 1) * arma.dispersionGrados;
  }

  // potencia-dispersion (pot-1): universal, de cualquier arma -- se suma
  // ENCIMA de la dispersionGrados propia del arma, nunca la sustituye.
  // Mismo patrón de giro hilvanado que fiabilidad y dispersionGrados arriba:
  // nunca azar sin hilvanar (nucleo-4, scripts/comprobar-sin-math-random.mjs).
  const amplitudPotenciaGrados = params.incluirDispersionPotencia ? dispersionPorPotenciaGrados(params.potencia) : 0;
  if (amplitudPotenciaGrados > 0) {
    const paso = siguienteAleatorio(aleatorio);
    aleatorio = paso.estado;
    anguloEfectivoGrados += (paso.valor * 2 - 1) * amplitudPotenciaGrados;
  }

  const origenY = params.origenY ?? alturaSuperficie(mascara, params.origenX) ?? params.alto - 1;
  const rad = (anguloEfectivoGrados * Math.PI) / 180;
  const v = velocidadDesdePotencia(params.potencia);
  const inicial = crearProyectil(params.origenX, origenY - ALTURA_CANON_PX, v * Math.cos(rad), -v * Math.sin(rad));

  // impacto-naves: un rastreador NUEVO por disparo -- su gracia de casco
  // propio es estado de ESTE vuelo, nunca compartido entre disparos ni
  // reutilizado entre turnos. Solo las naves VIVAS son cuerpo de colisión
  // (imp-1); el llamante filtra las muertas antes de pasar `params.naves`.
  const rastreadorNaves =
    params.naves && params.tiradorId !== undefined ? crearRastreadorImpactoNaves(params.naves, params.tiradorId) : undefined;

  const {
    puntos: puntosDeImpacto,
    perdido: proyectilPerdido,
    salida,
    puntosPenetrados,
    aleatorio: aleatorioTrasVuelo,
    pasos: pasosVuelo,
  } = arma.comportamiento.tipo === "rafaga"
    ? resolverRafagaSecuencial(arma, arma.comportamiento.factoresPotencia, params, params.origenX, origenY - ALTURA_CANON_PX, rad, aleatorio)
    : resolverPuntosDeImpacto(
        arma,
        inicial,
        params.gravedad,
        params.deriva,
        mascara,
        params.ancho,
        params.alto,
        aleatorio,
        params.planetas,
        rastreadorNaves,
      );

  // minirobot: el vuelo acaba en un planeta y ahí se queda; ni cráter ni daño
  // hasta que avanzar() lo haga detonar en un turno posterior. Si ha tocado un
  // casco, en cambio, detona al instante como cualquier otra arma.
  const robotPosado =
    arma.comportamiento.tipo === "minirobot" && puntosDeImpacto.length > 0 && puntosDeImpacto[0].impactoNave === undefined;

  // diferido: el punto de llegada solo se marca; el daño y la huella los pone
  // avanzar() cuando cae el golpe, aunque el vuelo haya tocado un casco.
  const golpeMarcado = arma.comportamiento.tipo === "diferido" && puntosDeImpacto.length > 0;

  if (fallo || proyectilPerdido || robotPosado || golpeMarcado) {
    const danioPorPunto = puntosDeImpacto.map(() => 0);
    return {
      mascara,
      aleatorio: aleatorioTrasVuelo,
      fallo,
      danioObjetivo: 0,
      danioPorPunto,
      danioPropio: 0,
      impactoPropio: null,
      desplazamientoObjetivoPx: 0,
      puntosDeImpacto,
      origenY,
      proyectilPerdido,
      salida: salida ?? null,
      pasosVuelo,
    };
  }

  mascara = clonarMascara(params.mascara);
  for (const punto of puntosDeImpacto) {
    aplicarHuellaDeArma(mascara, arma, punto);
  }

  // armas-nuevas (arm-3): el túnel de la Barrena -- cada punto que atravesó
  // sólido de camino, excavado con el mismo radio y signo que su cráter
  // final. Solo definido para huella "circular"; ningún arma con
  // penetracionPx del catálogo declara otra cosa.
  if (puntosPenetrados && puntosPenetrados.length > 0 && arma.huella.tipo === "circular") {
    for (const punto of puntosPenetrados) {
      aplicarHuellaCircular(mascara, punto.x, punto.y, arma.huella.radio, arma.huella.signo);
    }
  }

  let danioPorPunto: number[] = puntosDeImpacto.map(() => 0);
  let danioPropio = 0;
  let impactoPropio: ResultadoDisparo["impactoPropio"] = null;
  let desplazamientoObjetivoPx = 0;

  const efecto = arma.efecto;
  if (efecto.tipo === "danio" || efecto.tipo === "danio-y-autodanio") {
    // imp-3: distancia EUCLÍDEA 2D al punto de detonación -- nunca solo en
    // X, que es como se medía antes de este bloque (herencia del suelo
    // plano, donde toda nave estaba a la misma altura y la X ya bastaba).
    const radioEfecto = radioEfectoEnMundo(arma, params.ancho, params.alto);
    const objetivoId = params.objetivoId ?? params.naves?.find((nave) => nave.x === params.objetivoX && nave.y === params.objetivoY)?.id;
    danioPorPunto = limitarDanioCombinado(arma, puntosDeImpacto.map((punto) =>
      danioPorDistancia(
        radioEfecto,
        efecto.danioMaximo,
        objetivoId !== undefined
          ? distanciaACasco(punto.x, punto.y, {
              id: objetivoId,
              x: params.objetivoX,
              y: params.objetivoY,
              integridad: params.naves?.find((nave) => nave.id === objetivoId)?.integridad,
            })
          : Math.hypot(punto.x - params.objetivoX, punto.y - params.objetivoY),
      ),
    ));
    if (efecto.tipo === "danio-y-autodanio") {
      danioPropio = efecto.autoDanioMaximo;
      aplicarHuellaCircular(mascara, params.origenX, origenY, efecto.radioAutoHuellaPx, "restar");
    }

    // imp-5: autoimpacto por gravedad -- SEPARADO de danioPropio (Despedida,
    // garantizado por catálogo en cada disparo). Solo ocurre cuando el
    // rastreador ha detenido el vuelo de verdad sobre el propio casco.
    // cat-4: la onda del gancho nunca daña a quien dispara.
    const puntoAutoimpacto =
      arma.ondaFraccionDiagonal !== undefined ? undefined : puntosDeImpacto.find((punto) => punto.impactoNave === params.tiradorId);
    if (puntoAutoimpacto) {
      const danio = danioPorDistancia(
        efecto.radioEfectoPx,
        efecto.danioMaximo,
        Math.hypot(puntoAutoimpacto.x - params.origenX, puntoAutoimpacto.y - origenY),
      );
      if (danio > 0) {
        impactoPropio = { danio, x: puntoAutoimpacto.x, y: puntoAutoimpacto.y };
      }
    }
  } else if (efecto.tipo === "empuje") {
    // Solo empuja si alcanza de verdad: un Gravitón que cae lejos se anuncia
    // como fallo y no puede mover a nadie (la distancia se mide al casco, como
    // el daño por área, y se tolera 1 u de redondeo sobre el borde).
    const puntoRelevante = puntosDeImpacto[0];
    const objetivoId = params.objetivoId ?? params.naves?.find((nave) => nave.x === params.objetivoX && nave.y === params.objetivoY)?.id;
    if (puntoRelevante !== undefined) {
      // Sin id de objetivo no hay silueta propia (varianteDeNave(-1) revienta):
      // se usa la de la variante 0, y el empuje de radio 0 sigue exigiendo tocar casco.
      const distancia = distanciaACasco(puntoRelevante.x, puntoRelevante.y, {
        id: objetivoId ?? 0,
        x: params.objetivoX,
        y: params.objetivoY,
        integridad: params.naves?.find((nave) => nave.id === objetivoId)?.integridad,
      });
      const alcanza =
        (objetivoId !== undefined && puntoRelevante.impactoNave === objetivoId) ||
        distancia <= radioEfectoEnMundo(arma, params.ancho, params.alto) + TOLERANCIA_ALCANCE_EMPUJE_PX;
      if (alcanza) {
        const direccion = Math.sign(params.objetivoX - puntoRelevante.x) || 1;
        desplazamientoObjetivoPx = direccion * efecto.desplazamientoPx;
      }
    }
  }

  const danioObjetivo = danioPorPunto.reduce((total, danio) => total + danio, 0);

  return {
    mascara,
    aleatorio: aleatorioTrasVuelo,
    fallo,
    danioObjetivo,
    danioPorPunto,
    danioPropio,
    impactoPropio,
    desplazamientoObjetivoPx,
    puntosDeImpacto,
    origenY,
    proyectilPerdido,
    salida: salida ?? null,
    pasosVuelo,
  };
}
