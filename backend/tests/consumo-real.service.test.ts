import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { movimientos, tiposMovimiento, ubicaciones } from '../src/db/schema.js';
import { insertarDetalle } from '../src/repositories/movimientos.repository.js';
import { borrarRevisionAlerta, guardarRevisionAlerta } from '../src/repositories/consumos.repository.js';
import { obtenerAlertas, obtenerConsumoReal, semanasEnteras } from '../src/services/consumo-real.service.js';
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
  fx = await sembrarEscenario({ productos3c: ['511', '380'] }); // FABRICA (1) → Panadería (47)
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
  it('descuenta el ajuste positivo del domingo, repartido entre áreas', async () => {
    await mov('RINT', '2026-10-13', fx.deposito.id, fx.area.id, '511', '300');
    await mov('RINT', '2026-10-14', fx.deposito.id, segundaArea, '511', '100');
    await mov('AJUSTE', '2026-10-18', balde101, fx.deposito.id, '511', '40'); // domingo: +40

    const r = await obtenerConsumoReal({ desde: '2026-10-12', hasta: '2026-10-18' });
    expect(r.semanas).toBe(1);
    const pan = r.items.find((i) => i.area_dep_3c === 47)!;
    const pas = r.items.find((i) => i.area_dep_3c === 48)!;
    expect(pan).toMatchObject({ abastecido: 300, devuelto: 30, consumo_real: 270, area_nombre: 'Panadería' });
    expect(pas).toMatchObject({ abastecido: 100, devuelto: 10, consumo_real: 90 });
  });

  it('el ajuste cargado el LUNES cuenta en la semana anterior; el del lunes siguiente, no', async () => {
    await mov('RINT', '2026-10-13', fx.deposito.id, fx.area.id, '511', '500');
    await mov('AJUSTE', '2026-10-12', balde101, fx.deposito.id, '511', '100'); // lunes de ESA semana → semana anterior
    await mov('AJUSTE', '2026-10-19', balde101, fx.deposito.id, '511', '50'); // lunes siguiente → esta semana

    const r = await obtenerConsumoReal({ desde: '2026-10-12', hasta: '2026-10-18' });
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({ abastecido: 500, devuelto: 50, consumo_real: 450 });
  });

  it('el faltante (ajuste negativo) va aparte y no cambia el consumo', async () => {
    await mov('RINT', '2026-10-13', fx.deposito.id, fx.area.id, '380', '200');
    await mov('AJUSTE', '2026-10-18', fx.deposito.id, balde101, '380', '15');
    const r = await obtenerConsumoReal({ desde: '2026-10-12', hasta: '2026-10-18' });
    expect(r.items[0]).toMatchObject({ abastecido: 200, devuelto: 0, faltante: 15, consumo_real: 200 });
  });

  it('NO usa los INVENTARIO de la foto de 3c ni los movimientos ANULADOS', async () => {
    await mov('RINT', '2026-10-13', fx.deposito.id, fx.area.id, '511', '300');
    await mov('RINT', '2026-10-14', fx.deposito.id, fx.area.id, '511', '999', { estado: 'ANULADO' });
    await mov('INVENTARIO', '2026-10-18', balde101, fx.deposito.id, '511', '200');
    await mov('AJUSTE', '2026-10-18', balde101, fx.deposito.id, '511', '10', { estado: 'ANULADO' });

    const r = await obtenerConsumoReal({ desde: '2026-10-12', hasta: '2026-10-18' });
    expect(r.items[0]).toMatchObject({ abastecido: 300, devuelto: 0, consumo_real: 300 });
    expect(r.sin_repartir).toEqual([]);
  });

  it('lo que sale hacia el balde o a un depósito no es consumo', async () => {
    await mov('RINT', '2026-10-13', fx.deposito.id, balde101, '511', '70');
    const r = await obtenerConsumoReal({ desde: '2026-10-12', hasta: '2026-10-18' });
    expect(r.items).toEqual([]);
  });

  it('un ajuste más grande que todo lo abastecido deja el consumo en 0 y el resto sin repartir', async () => {
    await mov('RINT', '2026-10-13', fx.deposito.id, fx.area.id, '511', '100');
    await mov('AJUSTE', '2026-10-18', balde101, fx.deposito.id, '511', '5000');
    const r = await obtenerConsumoReal({ desde: '2026-10-12', hasta: '2026-10-18' });
    expect(r.items[0]).toMatchObject({ devuelto: 100, consumo_real: 0 });
    expect(r.sin_repartir).toEqual([
      expect.objectContaining({ producto_3c: '511', positivo: 4900, negativo: 0, producto_nombre: 'Producto 511' }),
    ]);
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
