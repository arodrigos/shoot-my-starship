import type { IdNave } from "@/sim/partida/tipos";
import type { TipoEvento as TipoEventoUniverso } from "@/sim/universo/tipos";

// Los siete tipos de evento de humor (humor-sistemico): un tipo aparte para
// que el selector de frases y el banco de reacciones indexen por él sin
// depender de la forma completa de EventoSimulacion.
export type TipoEventoHumor =
  | "autoimpacto"
  | "deriva-traiciona"
  | "derrumbe-bajo-el-lider"
  | "arma-falla"
  | "enterrado"
  | "caida-al-vacio"
  | "tiro-imposible-acertado";

// Orden estable, usado por los tests (humor-3) y por cualquier UI que quiera
// listar los siete tipos sin duplicar el literal.
export const TIPOS_EVENTO_HUMOR: readonly TipoEventoHumor[] = [
  "autoimpacto",
  "deriva-traiciona",
  "derrumbe-bajo-el-lider",
  "arma-falla",
  "enterrado",
  "caida-al-vacio",
  "tiro-imposible-acertado",
];

// Unión discriminada, ampliada en humor-sistemico con los siete eventos de
// humor que describe la arquitectura: el núcleo los emite, la cáscara los
// convierte en espectáculo (sacudida, texto, repetición). Ampliar una unión
// discriminada es aditivo; avanzar() ya podía emitirlos sin que este fichero
// necesitara ninguna otra forma nueva.
export type EventoSimulacion =
  | {
      // eventos-universo: un evento del catálogo ha ocurrido. `perdido` si su
      // afectado murió antes de que llegara.
      readonly tipo: "evento-universo";
      readonly evento: TipoEventoUniverso;
      readonly nave: IdNave;
      readonly origen: "calendario" | "arma-gratis";
      readonly perdido?: boolean;
    }
  | {
      readonly tipo: "disparo";
      readonly nave: IdNave;
      readonly arma: string;
      readonly anguloGrados: number;
      readonly potencia: number;
    }
  | {
      readonly tipo: "impacto";
      readonly x: number;
      readonly y: number;
      readonly objetivo: IdNave;
      readonly danio: number;
      // Solo lo produce el Gravitón de Segunda Mano (balistica-armas):
      // positivo hacia +x. Opcional para no romper los eventos ya emitidos
      // por armas sin efecto de empuje.
      readonly desplazamientoPx?: number;
      // contacto-honesto (con-2): la nave cuya silueta
      // ha detenido el vuelo en este punto, paralelo a PuntoDeImpacto.impactoNave
      // -- undefined cuando el punto es una detonación normal contra el
      // terreno, sin tocar ningún núcleo. Opcional para no romper los eventos
      // ya emitidos antes de este bloque.
      readonly impactoNave?: IdNave;
    }
  // La nave que se ha hecho daño a sí misma (Despedida): paralelo al evento
  // "impacto" con objetivo === nave, pero con nombre propio para que la
  // presentación y el selector de frases no tengan que inferirlo comparando
  // ids.
  | { readonly tipo: "autoimpacto"; readonly nave: IdNave; readonly danio: number }
  // El disparo habría dado en el blanco con deriva cero y no lo ha hecho con
  // la deriva del mapa: la nave que dispara es la "traicionada".
  | { readonly tipo: "deriva-traiciona"; readonly nave: IdNave }
  // El terreno bajo quien iba en cabeza (más integridad) pierde apoyo como
  // efecto colateral de este disparo, sin ser el objetivo directo.
  | { readonly tipo: "derrumbe-bajo-el-lider"; readonly nave: IdNave }
  // La tirada de fiabilidad del arma ha fallado: el disparo vuela pero no
  // aplica huella ni daño.
  | { readonly tipo: "arma-falla"; readonly nave: IdNave; readonly arma: string }
  // El terreno bajo la nave ha subido lo bastante como para sepultarla
  // (el Vertedero Portátil es el caso principal, no el único posible).
  | { readonly tipo: "enterrado"; readonly nave: IdNave }
  // La nave se ha quedado sin suelo en su columna (transición, no estado).
  // Evento de humor puro: no cambia la integridad ni fuerza el fin de
  // partida, ver el comentario de caeAlVacio en eventosHumor.ts.
  | { readonly tipo: "caida-al-vacio"; readonly nave: IdNave }
  // El ángulo/potencia disparados se alejan mucho de la solución balística
  // exacta para esa potencia y aun así el disparo ha dado en el objetivo.
  | { readonly tipo: "tiro-imposible-acertado"; readonly nave: IdNave; readonly objetivo: IdNave }
  // grav-6 / render-espacio (esp-1, esp-6): el proyectil ha agotado el
  // presupuesto de vuelo multipozo sin cumplir nunca su condición de parada
  // -- una órbita estable de facto. No es un fallo de fiabilidad (arma-falla,
  // que sí tiene punto de caída): aquí no hay ningún punto de impacto que
  // mostrar, el turno pasa igual.
  // arma: qué arma se perdió, para que el texto del turno distinga el gancho
  // que no encuentra a qué agarrarse de un disparo atrapado en órbita.
  // salida-pantalla: `salida` solo viene cuando el tiro se perdió al salir del
  // encuadre (borde y punto de salida), no en la órbita sin fin.
  | {
      readonly tipo: "proyectil-perdido";
      readonly nave: IdNave;
      readonly arma?: string;
      readonly salida?: { readonly borde: "arriba" | "abajo" | "izquierda" | "derecha"; readonly x: number; readonly y: number };
    }
  // nucleo-n-naves-2: una tercera nave que el área del disparo alcanza sin
  // ser el objetivo declarado. Evento propio y no un "impacto" más porque la
  // presentación pinta una explosión por cada "impacto" y aquí el punto ya
  // está dibujado; esto solo anuncia quién ha perdido integridad.
  | { readonly tipo: "danio-colateral"; readonly nave: IdNave; readonly danio: number }
  // desplazamiento-tras-impacto: la nave que ha recibido daño se recoloca
  // (con `reserva` distinta de "ninguna" no hubo destino normal, ver
  // desplazamiento.ts). Lleva origen y destino porque la presentación anima
  // el trayecto y deja una marca en el sitio donde estaba.
  | {
      readonly tipo: "desplazamiento";
      readonly nave: IdNave;
      readonly desdeX: number;
      readonly desdeY: number;
      readonly x: number;
      readonly y: number;
      readonly reserva: "ninguna" | "lateral" | "se-queda";
      // Recorrido simulado, del origen al destino: la cáscara anima la nave
      // por estos mismos puntos en vez de interpolar en línea recta.
      readonly puntos: readonly { readonly x: number; readonly y: number }[];
      readonly motivoParada: "longitud" | "planeta" | "nave" | "esquina";
    }
  // naves-nunca-dentro: la nave terminó el turno en una posición inválida
  // (dentro de un sólido, del borde o de otra nave) y se ha apoyado en el
  // sitio válido más cercano. La presentación la desliza en vez de saltar.
  | {
      readonly tipo: "nave-asentada";
      readonly nave: IdNave;
      readonly desdeX: number;
      readonly desdeY: number;
      readonly x: number;
      readonly y: number;
    }
  // minirobot: el robot se ha posado tras el disparo, ha saltado a otro planeta
  // (con el número de saltos hechos) o ha detonado sobre su objetivo. La
  // detonación llega además en resultadoTurno.detonaciones para dibujarla.
  | { readonly tipo: "robot-posado"; readonly nave: IdNave; readonly x: number; readonly y: number }
  | {
      readonly tipo: "robot-salta";
      readonly nave: IdNave;
      readonly desdeX: number;
      readonly desdeY: number;
      readonly x: number;
      readonly y: number;
      readonly saltos: number;
    }
  | { readonly tipo: "robot-detona"; readonly nave: IdNave; readonly objetivo: IdNave; readonly x: number; readonly y: number; readonly danio: number }
  // diferido: la marca queda en (x, y) tras el disparo; cuando cae llega
  // además en resultadoTurno.detonaciones para dibujar la explosión.
  | { readonly tipo: "golpe-marcado"; readonly nave: IdNave; readonly x: number; readonly y: number }
  | { readonly tipo: "golpe-cae"; readonly nave: IdNave; readonly x: number; readonly y: number; readonly danio: number }
  // escudo-y-propulsores: el escudo se activa, absorbe un golpe (con el daño
  // que habría hecho, para que la cáscara lo anuncie) o la nave vuela con los
  // propulsores (origen, destino y por qué paró).
  | { readonly tipo: "escudo-activado"; readonly nave: IdNave; readonly turnos: number }
  | { readonly tipo: "escudo-bloquea"; readonly nave: IdNave; readonly danio: number }
  | {
      readonly tipo: "propulsores";
      readonly nave: IdNave;
      readonly desdeX: number;
      readonly desdeY: number;
      readonly x: number;
      readonly y: number;
      readonly motivo: "alcance" | "obstaculo" | "tiempo";
      // Ruta simulada, del origen al destino: la cáscara reproduce la nave por
      // ella y borra la punteada por detrás.
      readonly puntos: readonly { readonly x: number; readonly y: number }[];
    }
  // eventos-objetos: un corazón o una tormenta ha tocado el casco de `nave`.
  // `cambio` es la vida realmente ganada (+) o perdida (-), ya con el tope.
  | { readonly tipo: "objeto-alcanza"; readonly objeto: "corazon" | "tormenta"; readonly nave: IdNave; readonly cambio: number }
  // muerte-subita: aviso una ronda antes y drenaje al empezar cada ronda desde
  // la décima (`danio` es lo que pierde cada nave viva).
  | { readonly tipo: "muerte-subita"; readonly fase: "aviso" | "drenaje"; readonly ronda: number; readonly danio: number }
  | { readonly tipo: "turno-fin"; readonly siguienteTurno: IdNave }
  // nucleo-n-naves: ganador nullable -- empate real cuando un disparo de
  // área deja sin vida a las dos últimas naves en pie a la vez.
  | { readonly tipo: "partida-fin"; readonly ganador: IdNave | null };
