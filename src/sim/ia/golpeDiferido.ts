import { buscarArma } from "@/sim/armas/catalogo";
import type { EstadoGolpe } from "@/sim/armas/golpeDiferido";
import { radioEfectoEnMundo } from "@/sim/armas/radioEfecto";
import { danioPorDistancia } from "@/sim/armas/resolver";
import { buscarEquipo } from "@/sim/equipo/catalogo";
import { volarConPropulsores } from "@/sim/equipo/propulsores";
import type { EstadoPartida, IdNave } from "@/sim/partida/tipos";

// Cuánto vale un golpe diferido frente a uno inmediato: el rival tiene un turno
// entero para apartarse, así que solo se cuenta una parte de su daño.
export const DESCUENTO_ESQUIVA = 0.6;

// Margen extra al apartarse: salir justo al borde del radio no es salir.
const MARGEN_ESQUIVA_PX = 12;
const ANGULOS_ESQUIVA = [0, 30, 60, 90, 120, 150, 180];
const POTENCIAS_ESQUIVA = [100, 60];

// Daño del golpe sobre donde está AHORA el objetivo, con descuento por esquiva
// (dif-5a). Cae sobre su casco (distancia 0), así que es el daño máximo del arma
// descontado; 0 si el objetivo no está vivo.
export function valorGolpeDiferido(armaId: string, estado: Pick<EstadoPartida, "naves" | "mundo">, objetivo: IdNave): number {
  const arma = buscarArma(armaId);
  if (estado.naves[objetivo].integridad <= 0 || arma.efecto.tipo !== "danio") return 0;
  const radio = radioEfectoEnMundo(arma, estado.mundo.ancho, estado.mundo.alto);
  return danioPorDistancia(radio, arma.efecto.danioMaximo, 0) * DESCUENTO_ESQUIVA * arma.fiabilidad;
}

// dif-5c: la IA no marca mientras tenga una marca propia pendiente, de modo que
// nunca cae a menos de un radio de efecto de ella.
export function tieneMarcaPropia(golpes: readonly EstadoGolpe[] | undefined, tirador: IdNave): boolean {
  return (golpes ?? []).some((golpe) => golpe.dueno === tirador);
}

function marcaQueAmenaza(estado: Pick<EstadoPartida, "naves" | "mundo" | "golpesPendientes">, tirador: IdNave, x: number, y: number): EstadoGolpe | undefined {
  return (estado.golpesPendientes ?? []).find((golpe) => {
    if (golpe.dueno === tirador) return false;
    const radio = radioEfectoEnMundo(buscarArma(golpe.armaId), estado.mundo.ancho, estado.mundo.alto);
    return Math.hypot(x - golpe.x, y - golpe.y) <= radio + MARGEN_ESQUIVA_PX;
  });
}

export interface EsquivaIA {
  readonly anguloGrados: number;
  readonly potencia: number;
}

// dif-5b: si la nave de la IA está dentro del radio de una marca ajena y puede
// pagar los propulsores, busca (determinista, sin azar) el primer rumbo cuyo
// destino queda fuera de todas las marcas ajenas.
export function elegirEsquiva(estado: EstadoPartida, tirador: IdNave): EsquivaIA | null {
  const nave = estado.naves[tirador];
  if (nave.y === undefined) return null;
  const saldo = estado.modo === "presupuesto" ? estado.saldos?.[tirador] : undefined;
  if (saldo !== undefined && saldo < buscarEquipo("propulsores").coste) return null;
  if (!marcaQueAmenaza(estado, tirador, nave.x, nave.y)) return null;
  const otras = estado.naves.flatMap((otra, id) => (id !== tirador && otra.integridad > 0 && otra.y !== undefined ? [{ x: otra.x, y: otra.y }] : []));
  for (const potencia of POTENCIAS_ESQUIVA) {
    for (const anguloGrados of ANGULOS_ESQUIVA) {
      const vuelo = volarConPropulsores({ desde: { x: nave.x, y: nave.y }, anguloGrados, potencia, mundo: estado.mundo, mascara: estado.mascara, planetas: estado.planetas, otras });
      if (!marcaQueAmenaza(estado, tirador, vuelo.destino.x, vuelo.destino.y)) return { anguloGrados, potencia };
    }
  }
  return null;
}
