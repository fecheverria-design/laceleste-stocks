import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { consumoAlertaRevisiones } from '../db/schema.js';
import { ordenPrecio } from './precio-vigente.js';

// ─────────────────────────────────────────────────────────────────────────────
// Consumo por área: lo que SALE de FABRICA (dep 1) hacia un área de consumo, por
// producto. "Área de consumo" = destino que NO lleva stock y no es balde (101/102):
// Panadería, Pastelería, Recetas, etc. (OJO: algunas áreas están tipeadas DEPOSITO en
// 3c, por eso el filtro es por lleva_stock, no por tipo). Alimenta el promedio semanal.
// ─────────────────────────────────────────────────────────────────────────────

export type FilaConsumo = {
  producto_3c: string;
  producto_nombre: string;
  unidad_base: string;
  area_id: number;
  area_dep_id_3c: number;
  area_nombre: string;
  total: string;
  renglones: number;
  precio_vigente: string | null; // última compra > 0; null = sin precio
  costo: string | null; // total × precio_vigente; null si no hay precio
};

export async function consumoPorArea(filtros: {
  desde: string;
  hasta: string;
  producto3c?: string;
}): Promise<FilaConsumo[]> {
  // Salidas de FABRICA a un área, MENOS lo que el área le devuelve a FABRICA (Rint
  // área→FABRICA, p. ej. 30 kg de jamón crudo el 01/12): lo devuelto no se consumió.
  // "Área de consumo" = no lleva stock y no es balde (101/102).
  const conds = [
    sql`m.estado = 'CONFIRMADO'`,
    sql`tm.codigo = 'RINT'`,
    sql`((uo.dep_id_3c = 1 AND ud.lleva_stock = false AND ud.dep_id_3c NOT IN (101, 102))
       OR (ud.dep_id_3c = 1 AND uo.lleva_stock = false AND uo.dep_id_3c NOT IN (101, 102)))`,
    sql`m.fecha BETWEEN ${filtros.desde} AND ${filtros.hasta}`,
  ];
  if (filtros.producto3c) conds.push(sql`d.producto_3c = ${filtros.producto3c}`);

  const res = await db.execute<FilaConsumo>(
    sql`WITH x AS (
          -- El área es el destino en una salida y el origen en una devolución.
          SELECT d.producto_3c,
                 CASE WHEN uo.dep_id_3c = 1 THEN ud.id ELSE uo.id END AS area_id,
                 CASE WHEN uo.dep_id_3c = 1 THEN d.cantidad_real ELSE -d.cantidad_real END AS cantidad
          FROM movimientos_detalle d
          JOIN movimientos m       ON m.id = d.movimiento_id
          JOIN tipos_movimiento tm ON tm.id = m.tipo_id
          JOIN ubicaciones uo      ON uo.id = m.origen_id
          JOIN ubicaciones ud      ON ud.id = m.destino_id
          WHERE ${sql.join(conds, sql` AND `)}
        )
        SELECT x.producto_3c, p.nombre AS producto_nombre, p.unidad_base,
               a.id AS area_id, a.dep_id_3c AS area_dep_id_3c, a.nombre AS area_nombre,
               sum(x.cantidad)::text AS total, count(*)::int AS renglones,
               v.precio::text AS precio_vigente,
               (sum(x.cantidad) * v.precio)::text AS costo
        FROM x
        JOIN ubicaciones a ON a.id = x.area_id
        JOIN productos p ON p.codigo_3c = x.producto_3c
        LEFT JOIN LATERAL (
          -- precio vigente del producto (misma prelación que el panel): ver precio-vigente.ts
          SELECT precio FROM precios
          WHERE producto_3c = x.producto_3c AND vigente_desde <= current_date AND precio > 0
          ORDER BY ${ordenPrecio()} LIMIT 1
        ) v ON TRUE
        GROUP BY x.producto_3c, p.nombre, p.unidad_base, a.id, a.dep_id_3c, a.nombre, v.precio
        HAVING sum(x.cantidad) > 0
        ORDER BY p.nombre, sum(x.cantidad) DESC`,
  );
  return res.rows;
}

// ─────────────────────────────────────────────────────────────────────────────
// CONSUMO REAL y ALERTA (la lógica vive en domain/consumo-real.ts; acá solo los datos).
// Mismo alcance que consumoPorArea: RINT que sale de FABRICA hacia un área de consumo,
// de cualquier origen (sync de la app del compañero o 3c). Los ANULADOS no cuentan.
// ─────────────────────────────────────────────────────────────────────────────

const ALCANCE_ABASTECIDO = sql`m.estado = 'CONFIRMADO'
  AND tm.codigo = 'RINT'
  AND uo.dep_id_3c = 1
  AND ud.lleva_stock = false
  AND ud.dep_id_3c NOT IN (101, 102)`;

export type FilaAbastecidoSemana = {
  semana: string;
  producto_3c: string;
  area_dep_3c: number;
  salidas: string; // FABRICA → área
  devoluciones: string; // área → FABRICA
};

/** Salidas y devoluciones por (semana lun→dom, producto, área) con fecha en [desde, hasta]. */
export async function abastecidoPorSemana(desde: string, hasta: string): Promise<FilaAbastecidoSemana[]> {
  const res = await db.execute<FilaAbastecidoSemana>(
    sql`SELECT date_trunc('week', m.fecha)::date::text AS semana, d.producto_3c,
               CASE WHEN uo.dep_id_3c = 1 THEN ud.dep_id_3c ELSE uo.dep_id_3c END AS area_dep_3c,
               coalesce(sum(d.cantidad_real) FILTER (WHERE uo.dep_id_3c = 1), 0)::text AS salidas,
               coalesce(sum(d.cantidad_real) FILTER (WHERE ud.dep_id_3c = 1), 0)::text AS devoluciones
        FROM movimientos_detalle d
        JOIN movimientos m       ON m.id = d.movimiento_id
        JOIN tipos_movimiento tm ON tm.id = m.tipo_id
        JOIN ubicaciones uo      ON uo.id = m.origen_id
        JOIN ubicaciones ud      ON ud.id = m.destino_id
        WHERE m.estado = 'CONFIRMADO' AND tm.codigo = 'RINT'
          AND ((uo.dep_id_3c = 1 AND ud.lleva_stock = false AND ud.dep_id_3c NOT IN (101, 102))
            OR (ud.dep_id_3c = 1 AND uo.lleva_stock = false AND uo.dep_id_3c NOT IN (101, 102)))
          AND m.fecha BETWEEN ${desde} AND ${hasta}
        GROUP BY 1, 2, 3`,
  );
  return res.rows;
}

export type FilaAjusteSemana = { semana: string; producto_3c: string; positivo: string; negativo: string };

/**
 * Ajustes de FABRICA contra el balde 101 (el conteo), por (semana, producto). La semana es
 * la de `fecha − 1 día`: el conteo del domingo a veces se carga el lunes (ver
 * domain/consumo-real.ts). Por eso se piden las fechas corridas un día: (desde, hasta + 1].
 *
 * Solo el CONTEO DEL DOMINGO del depósito (J, 17/12): tipo AJUSTE con fecha domingo, o lunes
 * cuando se cargó un día tarde. Los ajustes sueltos de mitad de semana no cuentan. Tampoco
 * los INVENTARIO de la foto horaria de 3c: absorben cualquier desfasaje entre la app y 3c,
 * todos los días, y después de un reemplazo de período quedan compensados por un recuento.
 */
export async function ajustesFabricaPorSemana(desde: string, hasta: string): Promise<FilaAjusteSemana[]> {
  const res = await db.execute<FilaAjusteSemana>(
    sql`SELECT date_trunc('week', m.fecha - 1)::date::text AS semana, d.producto_3c,
               coalesce(sum(d.cantidad_real) FILTER (WHERE uo.dep_id_3c = 101), 0)::text AS positivo,
               coalesce(sum(d.cantidad_real) FILTER (WHERE ud.dep_id_3c = 101), 0)::text AS negativo
        FROM movimientos_detalle d
        JOIN movimientos m       ON m.id = d.movimiento_id
        JOIN tipos_movimiento tm ON tm.id = m.tipo_id
        JOIN ubicaciones uo      ON uo.id = m.origen_id
        JOIN ubicaciones ud      ON ud.id = m.destino_id
        WHERE m.estado = 'CONFIRMADO'
          AND tm.codigo = 'AJUSTE'
          AND ((uo.dep_id_3c = 101 AND ud.dep_id_3c = 1) OR (uo.dep_id_3c = 1 AND ud.dep_id_3c = 101))
          AND extract(isodow FROM m.fecha) IN (7, 1)
          AND m.fecha > ${desde}::date AND m.fecha <= ${hasta}::date + 1
        GROUP BY 1, 2`,
  );
  return res.rows;
}

export type FilaAbastecimientoDia = { fecha: string; producto_3c: string; area_dep_3c: number; cantidad: string };

/** Abastecido por (día, producto, área) con fecha en [desde, hasta]: la serie de la alerta. */
export async function abastecimientoDiario(desde: string, hasta: string): Promise<FilaAbastecimientoDia[]> {
  const res = await db.execute<FilaAbastecimientoDia>(
    sql`SELECT m.fecha::text AS fecha, d.producto_3c, ud.dep_id_3c AS area_dep_3c,
               sum(d.cantidad_real)::text AS cantidad
        FROM movimientos_detalle d
        JOIN movimientos m       ON m.id = d.movimiento_id
        JOIN tipos_movimiento tm ON tm.id = m.tipo_id
        JOIN ubicaciones uo      ON uo.id = m.origen_id
        JOIN ubicaciones ud      ON ud.id = m.destino_id
        WHERE ${ALCANCE_ABASTECIDO} AND m.fecha BETWEEN ${desde} AND ${hasta}
        GROUP BY 1, 2, 3`,
  );
  return res.rows;
}

export type FilaInfoProducto = { producto_3c: string; nombre: string; unidad_base: string; precio_vigente: string | null };

/** Nombre, unidad y precio vigente de una lista de productos (para armar las filas). */
export async function infoProductos(codigos: string[]): Promise<FilaInfoProducto[]> {
  if (codigos.length === 0) return [];
  const res = await db.execute<FilaInfoProducto>(
    sql`SELECT p.codigo_3c AS producto_3c, p.nombre, p.unidad_base, v.precio::text AS precio_vigente
        FROM productos p
        LEFT JOIN LATERAL (
          SELECT precio FROM precios
          WHERE producto_3c = p.codigo_3c AND vigente_desde <= current_date AND precio > 0
          ORDER BY ${ordenPrecio()} LIMIT 1
        ) v ON TRUE
        WHERE p.codigo_3c IN (${sql.join(codigos.map((c) => sql`${c}`), sql`, `)})`,
  );
  return res.rows;
}

/** Nombres de las áreas por dep_id_3c. */
export async function nombresAreas(): Promise<{ dep_id_3c: number; nombre: string }[]> {
  const res = await db.execute<{ dep_id_3c: number; nombre: string }>(
    sql`SELECT dep_id_3c, nombre FROM ubicaciones WHERE dep_id_3c IS NOT NULL`,
  );
  return res.rows;
}

export type FilaRevisionAlerta = {
  fecha: string;
  area_dep_3c: number;
  producto_3c: string;
  nota: string | null;
  revisado_por: string | null;
  revisado_en: string;
};

export async function revisionesAlerta(desde: string, hasta: string): Promise<FilaRevisionAlerta[]> {
  const res = await db.execute<FilaRevisionAlerta>(
    sql`SELECT r.fecha::text AS fecha, r.area_dep_3c, r.producto_3c, r.nota, u.nombre AS revisado_por,
               to_char(r.revisado_en, 'DD/MM/YYYY HH24:MI') AS revisado_en
        FROM consumo_alerta_revisiones r
        LEFT JOIN usuarios u ON u.id = r.usuario_id
        WHERE r.fecha BETWEEN ${desde} AND ${hasta}`,
  );
  return res.rows;
}

/** Marca una alerta como revisada (o pisa la nota si ya lo estaba). */
export async function guardarRevisionAlerta(datos: {
  fecha: string;
  areaDep3c: number;
  producto3c: string;
  nota: string | null;
  usuarioId: number;
}): Promise<void> {
  await db
    .insert(consumoAlertaRevisiones)
    .values(datos)
    .onConflictDoUpdate({
      target: [consumoAlertaRevisiones.fecha, consumoAlertaRevisiones.areaDep3c, consumoAlertaRevisiones.producto3c],
      set: { nota: sql`excluded.nota`, usuarioId: sql`excluded.usuario_id`, revisadoEn: sql`now()` },
    });
}

/** Saca el check de una alerta. */
export async function borrarRevisionAlerta(datos: { fecha: string; areaDep3c: number; producto3c: string }): Promise<void> {
  await db.execute(
    sql`DELETE FROM consumo_alerta_revisiones
        WHERE fecha = ${datos.fecha} AND area_dep_3c = ${datos.areaDep3c} AND producto_3c = ${datos.producto3c}`,
  );
}
