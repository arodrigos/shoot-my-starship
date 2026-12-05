import { test, expect, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";

// arma-golpe-diferido: dif-2. Se juega por la portada real, en el mapa sembrado de
// siempre, con el escenario fijado para que el rival quede fuera de tiro.
const MAPA_SEMBRADO = "calma-de-los-restos";
const TAMANOS = [
  { w: 360, h: 640 },
  { w: 820, h: 1180 },
  { w: 1180, h: 820 },
];

async function empezar(page: Page, tam: { w: number; h: number }): Promise<void> {
  await page.setViewportSize({ width: tam.w, height: tam.h });
  await page.goto(`/?mapa=${MAPA_SEMBRADO}`);
  await page.getByTestId("humanos-1").click();
  await page.getByTestId("ias-1").click();
  await page.getByTestId("boton-jugar").click();
  await page.waitForSelector("#game-container canvas");
  await page.waitForFunction(
    () => window.__debug.terreno?.listo === true && window.__debug.control !== undefined && window.__debug.cargarEscenario !== undefined,
  );
  if (await page.getByTestId("ayuda-cerrar").isVisible()) await page.getByTestId("ayuda-cerrar").click();
  await page.waitForFunction(() => window.__debug.control!.puedeDisparar === true, undefined, { timeout: 60000 });
  mkdirSync("capturas", { recursive: true });
  await page.evaluate(() => {
    const mundo = window.__debug.mundo!;
    window.__debug.cargarEscenario!({
      naves: [
        { x: 120, y: mundo.alto / 2, integridad: 150 },
        { x: mundo.ancho - 120, y: mundo.alto / 2, integridad: 150 },
      ],
      arma: "paquete-certificado",
      anguloGrados: 50,
      potencia: 75,
    });
  });
  await page.waitForFunction(() => window.__debug.control!.puedeDisparar === true);
}

for (const t of TAMANOS) {
  test(`dif-2: la marca se ve y se anuncia, persiste en el turno del rival y cae al empezar el siguiente turno propio (${t.w}x${t.h})`, async ({ page }) => {
    test.setTimeout(300000);
    // registroDetonaciones solo guarda la primera detonación de cada turno (la del rival);
    // la de la caída llega en la misma lista, así que se recoge de __debug.detonaciones.
    await page.addInitScript(() => {
      const vistas = new Set<string>();
      (window as unknown as { __armasVistas: Set<string> }).__armasVistas = vistas;
      setInterval(() => (window.__debug?.detonaciones ?? []).forEach((d) => vistas.add(d.armaId)), 10);
    });
    await empezar(page, t);
    await page.getByTestId("disparar").click();
    await page.waitForFunction(() => (window.__debug.golpesPendientes?.length ?? 0) === 1, undefined, { timeout: 90000, polling: "raf" });
    const marca = await page.evaluate(() => window.__debug.golpesPendientes![0]);
    // La marca cae dentro del lienzo, es decir, dentro del encuadre de la cámara.
    const lienzo = await page.locator("#game-container canvas").boundingBox();
    expect(lienzo).not.toBeNull();
    expect(marca.pantallaX).toBeGreaterThanOrEqual(lienzo!.x);
    expect(marca.pantallaX).toBeLessThanOrEqual(lienzo!.x + lienzo!.width);
    expect(marca.pantallaY).toBeGreaterThanOrEqual(lienzo!.y);
    expect(marca.pantallaY).toBeLessThanOrEqual(lienzo!.y + lienzo!.height);
    await page.waitForFunction(() => /Golpe marcado cerca de /.test(window.__debug.resultadoTurno ?? ""), undefined, { timeout: 30000 });
    await page.screenshot({ path: `capturas/arma-golpe-diferido-25-marca-${t.w}x${t.h}.png` });
    // Turno del rival: la marca sigue en el mundo.
    await page.waitForFunction(() => window.__debug.control!.puedeDisparar !== true, undefined, { timeout: 30000 }).catch(() => undefined);
    expect(await page.evaluate(() => window.__debug.golpesPendientes?.length ?? 0)).toBe(1);
    await page.screenshot({ path: `capturas/arma-golpe-diferido-25-turno-rival-${t.w}x${t.h}.png` });
    // Al empezar el siguiente turno propio la marca ya ha caído: una detonación del paquete y la lista vacía.
    await page.waitForFunction(() => (window.__debug.golpesPendientes?.length ?? 0) === 0, undefined, { timeout: 120000, polling: "raf" });
    await page.screenshot({ path: `capturas/arma-golpe-diferido-25-caida-${t.w}x${t.h}.png` });
    expect(await page.evaluate(() => (window as unknown as { __armasVistas: Set<string> }).__armasVistas.has("paquete-certificado"))).toBe(true);
  });
}
