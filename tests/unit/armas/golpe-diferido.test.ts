import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { crearEstadoAleatorio } from "@/sim/aleatorio";
import { buscarArma } from "@/sim/armas/catalogo";
import { faseDeGolpes, puntoDeCaida, type EstadoGolpe } from "@/sim/armas/golpeDiferido";
import { avanzar } from "@/sim/partida/avanzar";
import { deserializarEstado, serializarEstado } from "@/sim/partida/serializacion";
import type { EstadoPartida, IdNave } from "@/sim/partida/tipos";
import { esSolido } from "@/sim/terreno/mascara";
import { crearMascaraPlana } from "../../utils/terrenoPlano";

const ANCHO = 1920;
const ALTO = 1080;
const SUELO_Y = 900;
const ID = "paquete-certificado";

function partida(integridades: readonly number[], golpes?: readonly EstadoGolpe[]): EstadoPartida {
  return {
    version: 1,
    mundo: { ancho: ANCHO, alto: ALTO, gravedad: 1, deriva: 0, etiquetaDeriva: "" },
    mascara: crearMascaraPlana(ANCHO, ALTO, SUELO_Y),
    naves: integridades.map((integridad, i) => ({ x: 300 + i * 500, integridad })),
    ordenTurno: integridades.map((_, i) => i as IdNave),
    turno: 0,
    numeroTurno: 0,
    aleatorio: crearEstadoAleatorio(7),
    resultado: { tipo: "en-curso" },
    ...(golpes ? { golpesPendientes: golpes } : {}),
  };
}

// Disparo inofensivo: baja potencia, cae junto al tirador y no toca a nadie.
function inofensivo(estado: EstadoPartida) {
  const objetivoId = estado.ordenTurno.find((id) => id !== estado.turno && estado.naves[id].integridad > 0) as IdNave;
  return { arma: "pepinazo-cortesia", anguloGrados: 80, potencia: 15, objetivoId };
}
const delPaquete = (t: { detonaciones: readonly { armaId: string }[] }) => t.detonaciones.filter((d) => d.armaId === ID);

test("dif-1: el paquete solo marca; no daña ni talla al llegar y deja un golpe pendiente", () => {
  const inicial = partida([100, 100, 100]);
  const antes = Uint8Array.from(inicial.mascara.datos);
  const turno = avanzar(inicial, { arma: ID, anguloGrados: 45, potencia: 60, objetivoId: 1 });
  assert.deepEqual(turno.estado.naves.map((n) => n.integridad), [100, 100, 100]);
  assert.deepEqual(turno.estado.mascara.datos, antes);
  assert.equal(turno.estado.golpesPendientes?.length, 1);
  assert.equal(turno.estado.golpesPendientes?.[0].dueno, 0);
  assert.equal(turno.detonaciones.length, 0);
  assert.ok(turno.eventos.some((e) => e.tipo === "golpe-marcado"));
});

test("dif-1: cae una sola vez al empezar el siguiente turno de su dueño", () => {
  // Marca del asiento 0 sobre la nave 1; cada asiento dispara en vacío.
  const golpe: EstadoGolpe = { dueno: 0, armaId: ID, x: 800, y: SUELO_Y };
  let estado = partida([100, 100, 100], [golpe]);
  estado = { ...estado, turno: 1 };
  let t = avanzar(estado, inofensivo(estado));
  assert.equal(t.estado.golpesPendientes?.length, 1, "el turno de B no resuelve el golpe de A");
  t = avanzar(t.estado, inofensivo(t.estado));
  assert.equal(t.estado.turno, 0);
  assert.equal(t.estado.golpesPendientes, undefined);
  assert.equal(t.detonaciones.filter((d) => d.armaId === ID).length, 1);
  assert.ok(t.estado.naves[1].integridad < 100, "B estaba en la vertical y recibe daño");
});

test("dif-1: el golpe de un asiento eliminado cae cuando se salta su asiento", () => {
  const golpe: EstadoGolpe = { dueno: 1, armaId: ID, x: 1300, y: SUELO_Y };
  const estado = partida([100, 0, 100], [golpe]);
  const t = avanzar(estado, inofensivo(estado));
  assert.equal(t.estado.turno, 2);
  assert.equal(t.estado.golpesPendientes, undefined);
  assert.equal(delPaquete(t).length, 1);
});

test("dif-1: dos golpes de dueños distintos se resuelven cada uno en el turno de su dueño", () => {
  const a: EstadoGolpe = { dueno: 1, armaId: ID, x: 100, y: SUELO_Y };
  const b: EstadoGolpe = { dueno: 2, armaId: ID, x: 1800, y: SUELO_Y };
  const t = avanzar(partida([100, 100, 100], [a, b]), inofensivo(partida([100, 100, 100])));
  assert.equal(t.estado.turno, 1);
  assert.deepEqual(t.estado.golpesPendientes, [b]);
  assert.equal(delPaquete(t).length, 1);
});

test("dif-1: el terreno añadido sobre la marca desvía la caída más arriba", () => {
  const estado = partida([100, 100]);
  const golpe: EstadoGolpe = { dueno: 0, armaId: ID, x: 1100, y: SUELO_Y };
  const mascara = { ...estado.mascara, datos: Uint8Array.from(estado.mascara.datos) };
  for (let y = 500; y < SUELO_Y; y++) mascara.datos[y * ANCHO + 1100] = estado.mascara.datos[SUELO_Y * ANCHO + 1100];
  assert.equal(puntoDeCaida(golpe, estado.naves, mascara, estado.mundo).y, 500);
  assert.equal(puntoDeCaida(golpe, estado.naves, estado.mascara, estado.mundo).y, SUELO_Y);
});

test("dif-3: guardar y cargar con un golpe pendiente da el mismo resultado de turno", () => {
  const marcado = avanzar(partida([100, 100]), { arma: ID, anguloGrados: 45, potencia: 60, objetivoId: 1 }).estado;
  const recargado = deserializarEstado(serializarEstado(marcado));
  assert.deepEqual(recargado.golpesPendientes, marcado.golpesPendientes);
  const a = avanzar(marcado, inofensivo(marcado));
  const b = avanzar(recargado, inofensivo(recargado));
  assert.deepEqual(a.estado.naves, b.estado.naves);
  assert.deepEqual(a.detonaciones, b.detonaciones);
});

test("dif-4: una nave que se aparta fuera del radio antes de la caída no recibe daño", () => {
  const golpe: EstadoGolpe = { dueno: 0, armaId: ID, x: 800, y: SUELO_Y };
  const radio = buscarArma(ID).efecto.tipo === "danio" ? buscarArma(ID).efecto : undefined;
  assert.ok(radio);
  const estado = partida([100, 100], [golpe]);
  const lejos = { ...estado, naves: [estado.naves[0], { ...estado.naves[1], x: 800 + 300 }] };
  const fase = faseDeGolpes({ golpes: [golpe], asientos: [0 as IdNave], naves: lejos.naves, mascara: lejos.mascara, mundo: lejos.mundo });
  assert.equal(fase.danios.get(1 as IdNave), undefined);
  assert.equal(fase.golpes.length, 0);
});

// Invariantes: cada golpe se resuelve exactamente una vez y la caída ocurre en su vertical.
test("property: para cualquier marca la detonación ocurre en su vertical, y resolver dos veces no repite", () => {
  fc.assert(
    fc.property(fc.integer({ min: 50, max: ANCHO - 50 }), fc.integer({ min: 0, max: 2 }), (x, dueno) => {
      const estado = partida([100, 100, 100]);
      const golpe: EstadoGolpe = { dueno: dueno as IdNave, armaId: ID, x, y: SUELO_Y };
      const asientos = [dueno as IdNave];
      const una = faseDeGolpes({ golpes: [golpe], asientos, naves: estado.naves, mascara: estado.mascara, mundo: estado.mundo });
      assert.equal(una.detonaciones.length, 1);
      assert.equal(una.detonaciones[0].x, x);
      assert.equal(una.golpes.length, 0);
      const dos = faseDeGolpes({ golpes: una.golpes, asientos, naves: estado.naves, mascara: una.mascara, mundo: estado.mundo });
      assert.equal(dos.detonaciones.length, 0);
      assert.ok(esSolido(estado.mascara, x, SUELO_Y + 5));
    }),
    { numRuns: 40 },
  );
});
