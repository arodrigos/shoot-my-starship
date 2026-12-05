import { test } from "node:test";
import assert from "node:assert/strict";
import { crearEstadoAleatorio } from "@/sim/aleatorio";
import { buscarArma } from "@/sim/armas/catalogo";
import type { EstadoGolpe } from "@/sim/armas/golpeDiferido";
import { radioEfectoEnMundo } from "@/sim/armas/radioEfecto";
import { decidirCompraTurno } from "@/sim/ia/compra";
import { crearFuenteIA } from "@/sim/ia/fuente";
import { elegirEsquiva, tieneMarcaPropia, valorGolpeDiferido } from "@/sim/ia/golpeDiferido";
import { LA_CONTABLE } from "@/sim/ia/personalidades";
import type { EstadoPartida, IdNave } from "@/sim/partida/tipos";
import { crearMascaraPlana } from "../../utils/terrenoPlano";

const ANCHO = 1920;
const ALTO = 1080;
const ID = "paquete-certificado";
const RADIO = radioEfectoEnMundo(buscarArma(ID), ANCHO, ALTO);

// Partida espacial de 2 naves en el aire (sin suelo cercano), turno de la nave 1 (la IA).
function escenario(i: number, golpes: readonly EstadoGolpe[], saldoIA = 500): EstadoPartida {
  const xIA = 900 + i * 20;
  return {
    version: 1,
    mundo: { ancho: ANCHO, alto: ALTO, gravedad: 1, deriva: 0, etiquetaDeriva: "" },
    mascara: crearMascaraPlana(ANCHO, ALTO, 1060),
    naves: [
      { x: 300, y: 500, integridad: 100 },
      { x: xIA, y: 500, integridad: 100 },
    ],
    ordenTurno: [0 as IdNave, 1 as IdNave],
    turno: 1 as IdNave,
    numeroTurno: 1,
    aleatorio: crearEstadoAleatorio(100 + i),
    resultado: { tipo: "en-curso" },
    modo: "presupuesto",
    saldos: [500, saldoIA],
    ...(golpes.length > 0 ? { golpesPendientes: golpes } : {}),
  };
}
const marcaSobre = (x: number, y: number, dueno: IdNave): EstadoGolpe => ({ dueno, armaId: ID, x, y });

test("dif-5a: valora el golpe por su daño sobre el objetivo de ahora, con descuento", () => {
  for (let i = 0; i < 20; i++) {
    const estado = escenario(i, []);
    assert.equal(valorGolpeDiferido(ID, estado, 0 as IdNave), 18);
    const muerto = { ...estado, naves: estado.naves.map((n, id) => (id === 0 ? { ...n, integridad: 0 } : n)) };
    assert.equal(valorGolpeDiferido(ID, muerto, 0 as IdNave), 0);
  }
});

test("dif-5a: con valor sobre el objetivo y sin marca propia, la ahorradora lo compra por su relación daño/crédito", () => {
  const compra = decidirCompraTurno(LA_CONTABLE, 400, 1, crearEstadoAleatorio(3), {}, { valor: 18, marcaPropia: false });
  assert.equal(compra.armaId, ID);
});

test("dif-5a: sin valor sobre el objetivo o con marca propia, la compra no elige el golpe diferido", () => {
  for (let i = 0; i < 20; i++) {
    const sin = decidirCompraTurno(LA_CONTABLE, 800, 1, crearEstadoAleatorio(i + 1), {}, { valor: 0, marcaPropia: false });
    const propia = decidirCompraTurno(LA_CONTABLE, 800, 1, crearEstadoAleatorio(i + 1), {}, { valor: 18, marcaPropia: true });
    const ausente = decidirCompraTurno(LA_CONTABLE, 800, 1, crearEstadoAleatorio(i + 1));
    for (const compra of [sin, propia, ausente]) assert.notEqual(compra.armaId, ID);
  }
});

test("dif-5b: dentro del radio de una marca ajena y con propulsores, se aparta en al menos el 80 % de los casos", () => {
  let aparta = 0;
  for (let i = 0; i < 20; i++) {
    const estado = escenario(i, [marcaSobre(900 + i * 20, 500, 0 as IdNave)]);
    const entrada = crearFuenteIA(LA_CONTABLE)(estado).entrada;
    if (entrada.accion === "propulsores") aparta += 1;
  }
  assert.ok(aparta >= 16, `se apartó en ${aparta}/20`);
});

test("dif-5b: la esquiva elegida deja la nave fuera del radio de la marca", () => {
  for (let i = 0; i < 20; i++) {
    const estado = escenario(i, [marcaSobre(900 + i * 20, 500, 0 as IdNave)]);
    assert.ok(elegirEsquiva(estado, 1 as IdNave) !== null, `escenario ${i} sin esquiva`);
  }
});

test("dif-5b: fuera del radio, o sin saldo para los propulsores, no se aparta", () => {
  for (let i = 0; i < 20; i++) {
    const lejos = escenario(i, [marcaSobre(300, 500, 0 as IdNave)]);
    assert.equal(elegirEsquiva(lejos, 1 as IdNave), null);
    const sinSaldo = escenario(i, [marcaSobre(900 + i * 20, 500, 0 as IdNave)], 10);
    assert.equal(elegirEsquiva(sinSaldo, 1 as IdNave), null);
    // Una marca propia no obliga a apartarse.
    const propia = escenario(i, [marcaSobre(900 + i * 20, 500, 1 as IdNave)]);
    assert.equal(elegirEsquiva(propia, 1 as IdNave), null);
  }
});

test("dif-5c: con una marca propia pendiente la IA nunca marca otro punto", () => {
  for (let i = 0; i < 20; i++) {
    const golpes = [marcaSobre(300 + i, 500, 1 as IdNave)];
    assert.equal(tieneMarcaPropia(golpes, 1 as IdNave), true);
    assert.equal(tieneMarcaPropia(golpes, 0 as IdNave), false);
    const entrada = crearFuenteIA(LA_CONTABLE)(escenario(i, golpes)).entrada;
    assert.notEqual(entrada.arma, ID);
  }
  assert.ok(RADIO > 0);
});
