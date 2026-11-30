import { buscarArma } from "@/sim/armas/catalogo";
import { radioEfectoEnMundo } from "@/sim/armas/radioEfecto";
import { aplicarHuellaDeArma, alturaSuperficie, danioPorDistancia } from "@/sim/armas/resolver";
import { distanciaACasco } from "@/sim/naves/contacto";
import type { Detonacion } from "@/sim/partida/detonaciones";
import type { EventoSimulacion } from "@/sim/partida/eventos";
import type { EstadoNave, IdNave, ParametrosMundo } from "@/sim/partida/tipos";
import { esSolido, type Mascara } from "@/sim/terreno/mascara";

// Serializable de punta a punta (dif-3): solo números y cadenas.
export interface EstadoGolpe {
  readonly dueno: IdNave;
  readonly armaId: string;
  readonly x: number;
  readonly y: number;
}

export function crearGolpe(dueno: IdNave, armaId: string, contacto: { readonly x: number; readonly y: number }): EstadoGolpe {
  return { dueno, armaId, x: contacto.x, y: contacto.y };
}

// Primer sólido o casco de la vertical x desde el borde superior; si no hay
// ninguno, la propia marca. El terreno que haya aparecido desde que se marcó
// (Vertedero) cuenta: se mira la máscara de ahora, no la del disparo.
export function puntoDeCaida(golpe: EstadoGolpe, naves: readonly EstadoNave[], mascara: Mascara, mundo: ParametrosMundo): { readonly x: number; readonly y: number } {
  const x = Math.round(golpe.x);
  const vivas = naves.flatMap((nave, id) => (nave.integridad > 0 ? [{ id: id as IdNave, x: nave.x, y: nave.y ?? alturaSuperficie(mascara, nave.x) ?? mundo.alto - 1, integridad: nave.integridad }] : []));
  for (let y = 0; y < mundo.alto; y += 1) {
    if (esSolido(mascara, x, y)) return { x: golpe.x, y };
    if (vivas.some((nave) => distanciaACasco(golpe.x, y, nave) <= 0)) return { x: golpe.x, y };
  }
  return { x: golpe.x, y: golpe.y };
}

export interface ResultadoFaseGolpes {
  readonly golpes: readonly EstadoGolpe[];
  readonly mascara: Mascara;
  readonly danios: ReadonlyMap<IdNave, number>;
  readonly detonaciones: Detonacion[];
  readonly eventos: EventoSimulacion[];
}

// Cae cada golpe cuyo dueño empieza turno o cuyo asiento se salta (eliminado):
// `asientos` son los asientos que se resuelven en este cierre, en orden. Un
// golpe se resuelve exactamente una vez porque sale de la lista al caer.
export function faseDeGolpes(params: {
  readonly golpes: readonly EstadoGolpe[];
  readonly asientos: readonly IdNave[];
  readonly naves: readonly EstadoNave[];
  readonly mascara: Mascara;
  readonly mundo: ParametrosMundo;
}): ResultadoFaseGolpes {
  const { naves, mundo } = params;
  let mascara = params.mascara;
  const eventos: EventoSimulacion[] = [];
  const detonaciones: Detonacion[] = [];
  const danios = new Map<IdNave, number>();
  const restantes = params.golpes.filter((golpe) => !params.asientos.includes(golpe.dueno));

  for (const asiento of params.asientos) {
    for (const golpe of params.golpes.filter((candidato) => candidato.dueno === asiento)) {
      const punto = puntoDeCaida(golpe, naves, mascara, mundo);
      const arma = buscarArma(golpe.armaId);
      const radio = radioEfectoEnMundo(arma, mundo.ancho, mundo.alto);
      const danioMaximo = arma.efecto.tipo === "danio" ? arma.efecto.danioMaximo : 0;
      let danioTotal = 0;
      naves.forEach((nave, id) => {
        if (nave.integridad <= 0) return;
        const y = nave.y ?? alturaSuperficie(mascara, nave.x) ?? mundo.alto - 1;
        const danio = danioPorDistancia(radio, danioMaximo, distanciaACasco(punto.x, punto.y, { id: id as IdNave, x: nave.x, y, integridad: nave.integridad }));
        if (danio > 0) danios.set(id as IdNave, (danios.get(id as IdNave) ?? 0) + danio);
        danioTotal += danio;
      });
      const clon: Mascara = { ancho: mascara.ancho, alto: mascara.alto, datos: Uint8Array.from(mascara.datos) };
      aplicarHuellaDeArma(clon, arma, punto);
      mascara = clon;
      detonaciones.push({ x: punto.x, y: punto.y, armaId: arma.id, radioEfectoU: radio, danioAplicado: danioTotal, sobre: danioTotal > 0 ? "nave" : "planeta" });
      eventos.push({ tipo: "golpe-cae", nave: golpe.dueno, x: punto.x, y: punto.y, danio: danioTotal });
    }
  }
  return { golpes: restantes, mascara, danios, detonaciones, eventos };
}
