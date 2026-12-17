import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { movimientos, tiposMovimiento, ubicaciones } from '../src/db/schema.js';
import { insertarDetalle } from '../src/repositories/movimientos.repository.js';
import { borrarRevisionAlerta, guardarRevisionAlerta } from '../src/repositories/consumos.repository.js';
import { obtenerAlertas, obtenerConsumoReal, semanasEnteras } from '../src/services/consumo-real.service.js';
import { obtenerConsumos } from '../src/services/consumos.service.js';
import { cerrarPool, limpiar, sembrarEscenario, type Fixtures } from './helpers/db.js';

// Consumo real y alertas contra la DB: lo que se testea acá es el ALCANCE de las queries
// (qué movimientos cuentan y en qué semana caen). La aritmética está en consumo-real.test.ts.

let fx: Fixtures;
let balde101: number;
let segundaArea: number;

async function tipoIdDe(codigo: string): Promise<number> {
  const [t] = await db.select({ id: tiposMovimiento.id }).from(tiposMovimiento).where(eq(tiposMovimiento.codigo, codigo));
  if (!t) throw new Error(`Falta el tipo ${codigo} (catálogo)`);
  return t.id;
}

async function mov(
  tipo: 'RINT' | 'AJUSTE' | 'INVENTARIO',
  fecha: string,
  origenId: number,
  destinoId: number,
  producto3c: string,
  cantidad: string,
  opts: { estado?: string } = {},
): Promise<void> {
  const [cab] = await db
    .insert(movimientos)
    .values({
      nro: `${tipo}-TEST-${Math.random().toString(36).slice(2, 9)}`,
      tipoId: await tipoIdDe(tipo),
      fecha,
      hora: '08:00:00',
      origenId,
      destinoId,
      estado: opts.estado ?? 'CONFIRMADO',
      usuarioId: fx.usuarioId,
      confirmadoEn: sql`now()`,
    })
    .returning({ id: movimientos.id });
  await db.transaction(async (tx) => {
    await insertarDetalle(tx, cab!.id, [{ producto3c, cantidadReal: cantidad, unidad: 'UN' }]);
  });
}

beforeEach(async () => {
  await limpiar();
  fx = await sembrarEscenario({ productos3c: ['511', '380', '419', '418'] }); // FABRICA (1) → Panadería (47)
  const [b] = await db
    .insert(ubicaciones)
    .values({ nombre: 'AJUSTES', tipo: 'DEPOSITO', depId3c: 101, llevaStock: false })
    .returning({ id: ubicaciones.id });
  const [a2] = await db
    .insert(ubicaciones)
    .values({ nombre: 'Pastelería', tipo: 'AREA', depId3c: 48, llevaStock: false })
    .returning({ id: ubicaciones.id });
  balde101 = b!.id;
  segundaArea = a2!.id;
});

afterAll(cerrarPool);

describe('semanasEnteras', () => {
  it('lleva el rango de lunes a domingo', () => {
    expect(semanasEnteras('2026-10-14', '2026-10-21')).toEqual({ desde: '2026-10-12', hasta: '2026-10-25', semanas: 2 });
  });
});

describe('obtenerConsumoReal', () => {
  const SEM = { desde: '2026-10-12', hasta: '2026-10-18' };

  it('descuenta el conteo del domingo POR PRODUCTO, sin repartir entre áreas', async () => {
    await mov('RINT', '2026-10-13', fx.deposito.id, fx.area.id, '511', '300');
    await mov('RINT', '2026-10-14', fx.deposito.id, segundaArea, '511', '100');
    await mov('AJUSTE', '2026-10-18', balde101, fx.deposito.id, '511', '40'); // domingo: +40

    const r = await obtenerConsumoReal(SEM);
    expect(r.semanas).toBe(1);
    expect(r.por_producto).toEqual([
      expect.objectContaining({ producto_3c: '511', salidas: 400, abastecido: 400, conteo_mas: 40, consumo_real: 360 }),
    ]);
    // Por área: lo recibido, sin corrección.
    expect(r.por_area.find((a) => a.area_dep_3c === 47)).toMatchObject({ neto: 300, area_nombre: 'Panadería' });
    expect(r.por_area.find((a) => a.area_dep_3c === 48)).toMatchObject({ neto: 100 });
  });

  it('las devoluciones de un área a FABRICA restan (el caso del jamón crudo)', async () => {
    await mov('RINT', '2026-10-13', fx.deposito.id, fx.area.id, '419', '80');
    await mov('RINT', '2026-10-15', fx.area.id, fx.deposito.id, '419', '30'); // Panadería devuelve 30

    const r = await obtenerConsumoReal(SEM);
    expect(r.por_producto[0]).toMatchObject({ salidas: 80, devoluciones: 30, abastecido: 50, consumo_real: 50 });
    expect(r.por_area[0]).toMatchObject({ salidas: 80, devoluciones: 30, neto: 50 });
  });

  it('solo vale el conteo de DOMINGO (o del lunes siguiente): los ajustes de mitad de semana no', async () => {
    await mov('RINT', '2026-10-13', fx.deposito.id, fx.area.id, '511', '500');
    await mov('AJUSTE', '2026-10-15', balde101, fx.deposito.id, '511', '77'); // jueves: no cuenta
    await mov('AJUSTE', '2026-10-12', balde101, fx.deposito.id, '511', '100'); // lunes de ESA semana → la anterior
    await mov('AJUSTE', '2026-10-19', balde101, fx.deposito.id, '511', '50'); // lunes siguiente → esta semana

    const r = await obtenerConsumoReal(SEM);
    expect(r.por_producto[0]).toMatchObject({ abastecido: 500, conteo_mas: 50, consumo_real: 450 });
  });

  it('el faltante del conteo va aparte y no cambia el consumo', async () => {
    await mov('RINT', '2026-10-13', fx.deposito.id, fx.area.id, '380', '200');
    await mov('AJUSTE', '2026-10-18', fx.deposito.id, balde101, '380', '15');
    const r = await obtenerConsumoReal(SEM);
    expect(r.por_producto[0]).toMatchObject({ abastecido: 200, conteo_menos: 15, consumo_real: 200 });
  });

  it('un faltante de una semana sin salidas aparece igual en su producto', async () => {
    await mov('AJUSTE', '2026-10-18', fx.deposito.id, balde101, '419', '7.79');
    const r = await obtenerConsumoReal(SEM);
    expect(r.por_producto).toEqual([expect.objectContaining({ producto_3c: '419', abastecido: 0, conteo_menos: 7.79, consumo_real: 0 })]);
    expect(r.por_area).toEqual([]);
  });

  it('NO usa los INVENTARIO de la foto de 3c ni los movimientos ANULADOS', async () => {
    await mov('RINT', '2026-10-13', fx.deposito.id, fx.area.id, '511', '300');
    await mov('RINT', '2026-10-14', fx.deposito.id, fx.area.id, '511', '999', { estado: 'ANULADO' });
    await mov('INVENTARIO', '2026-10-18', balde101, fx.deposito.id, '511', '200');
    await mov('AJUSTE', '2026-10-18', balde101, fx.deposito.id, '511', '10', { estado: 'ANULADO' });
    const r = await obtenerConsumoReal(SEM);
    expect(r.por_producto[0]).toMatchObject({ abastecido: 300, conteo_mas: 0, consumo_real: 300 });
  });

  it('lo que sale hacia el balde no es consumo ni devolución', async () => {
    await mov('RINT', '2026-10-13', fx.deposito.id, balde101, '511', '70');
    const r = await obtenerConsumoReal(SEM);
    expect(r.por_producto).toEqual([]);
  });

  it('un conteo más grande que lo que salió deja el consumo en 0 y el resto sin explicar', async () => {
    await mov('RINT', '2026-10-13', fx.deposito.id, fx.area.id, '511', '100');
    await mov('AJUSTE', '2026-10-18', balde101, fx.deposito.id, '511', '5000');
    const r = await obtenerConsumoReal(SEM);
    expect(r.por_producto[0]).toMatchObject({ conteo_mas: 100, conteo_sin_explicar: 4900, consumo_real: 0 });
  });

  it('una semana pedida trae SOLO esa semana (el bug del filtro)', async () => {
    await mov('RINT', '2026-10-13', fx.deposito.id, fx.area.id, '418', '1600');
    await mov('RINT', '2026-10-20', fx.deposito.id, fx.area.id, '418', '1861.5');
    const r = await obtenerConsumoReal(SEM);
    expect(r.por_producto[0]).toMatchObject({ salidas: 1600 });
  });
});

describe('obtenerConsumos (solapa Abastecido)', () => {
  it('resta lo que el área devuelve a FABRICA', async () => {
    await mov('RINT', '2026-10-13', fx.deposito.id, fx.area.id, '419', '80');
    await mov('RINT', '2026-10-15', fx.area.id, fx.deposito.id, '419', '30');
    await mov('RINT', '2026-10-14', fx.deposito.id, segundaArea, '419', '10');
    const r = await obtenerConsumos({ desde: '2026-10-12', hasta: '2026-10-18' });
    expect(r.items.find((i) => i.area_dep_id_3c === 47)).toMatchObject({ total: 50, area_nombre: 'Panadería' });
    expect(r.items.find((i) => i.area_dep_id_3c === 48)).toMatchObject({ total: 10 });
  });

  it('un área que devolvió todo lo que recibió no aparece', async () => {
    await mov('RINT', '2026-10-13', fx.deposito.id, fx.area.id, '419', '30');
    await mov('RINT', '2026-10-15', fx.area.id, fx.deposito.id, '419', '30');
    const r = await obtenerConsumos({ desde: '2026-10-12', hasta: '2026-10-18' });
    expect(r.items).toEqual([]);
  });
});

describe('obtenerAlertas', () => {
  async function serieNormal(): Promise<void> {
    for (const [fecha, c] of [
      ['2026-10-05', '300'],
      ['2026-10-06', '350'],
      ['2026-10-07', '250'],
      ['2026-10-08', '300'],
    ] as const) {
      await mov('RINT', fecha, fx.deposito.id, fx.area.id, '511', c);
    }
  }

  it('marca el abastecimiento atípico, usando antecedentes anteriores a `desde`', async () => {
    await serieNormal();
    await mov('RINT', '2026-10-13', fx.deposito.id, fx.area.id, '511', '700');
    await mov('RINT', '2026-10-13', fx.deposito.id, fx.area.id, '511', '650'); // mismo día: 1350

    const r = await obtenerAlertas({ desde: '2026-10-12', hasta: '2026-10-18' });
    expect(r.regla).toEqual({ factor: 3, ventana_dias: 56, min_muestras: 4 });
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({ fecha: '2026-10-13', cantidad: 1350, mediana: 300, veces: 4.5, area_nombre: 'Panadería', revision: null });
    expect(r.pendientes).toBe(1);
  });

  it('el check "revisado" queda a nombre de quien lo hizo y se puede sacar', async () => {
    await serieNormal();
    await mov('RINT', '2026-10-13', fx.deposito.id, fx.area.id, '511', '1350');
    const caso = { fecha: '2026-10-13', areaDep3c: 47, producto3c: '511' };

    await guardarRevisionAlerta({ ...caso, nota: 'pedido especial', usuarioId: fx.usuarioId });
    await guardarRevisionAlerta({ ...caso, nota: 'pedido especial (torta de 15)', usuarioId: fx.usuarioId }); // pisa
    let r = await obtenerAlertas({ desde: '2026-10-12', hasta: '2026-10-18' });
    expect(r.items[0]!.revision).toMatchObject({ nota: 'pedido especial (torta de 15)', revisado_por: 'Tester' });
    expect(r.pendientes).toBe(0);

    await borrarRevisionAlerta(caso);
    r = await obtenerAlertas({ desde: '2026-10-12', hasta: '2026-10-18' });
    expect(r.items[0]!.revision).toBeNull();
  });
});
