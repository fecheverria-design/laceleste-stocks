import {
  ALERTA_FACTOR,
  ALERTA_MIN_MUESTRAS,
  ALERTA_VENTANA_DIAS,
  detectarAlertas,
  lunesDe,
  corregirPorConteo,
  sumarDias,
} from '../domain/consumo-real.js';
import {
  abastecidoPorSemana,
  abastecimientoDiario,
  ajustesFabricaPorSemana,
  infoProductos,
  nombresAreas,
  revisionesAlerta,
} from '../repositories/consumos.repository.js';

// Consumo real por (producto, área) en un período de semanas enteras, y la lista de
// abastecimientos atípicos. La lógica está en domain/consumo-real.ts; acá se juntan los
// datos, se suma por período y se le pone nombre a cada cosa.

const r3 = (n: number): number => Math.round(n * 1000) / 1000;
const r2 = (n: number): number => Math.round(n * 100) / 100;

// Vista POR PRODUCTO: acá vive la corrección del conteo del domingo del depósito.
export interface ConsumoRealProducto {
  producto_3c: string;
  producto_nombre: string | null;
  unidad_base: string | null;
  salidas: number; // FABRICA → áreas
  devoluciones: number; // áreas → FABRICA
  abastecido: number; // salidas − devoluciones (semana a semana, sin bajar de 0)
  conteo_mas: number; // lo que el conteo del domingo encontró de más y se descuenta
  conteo_sin_explicar: number; // lo que encontró de más POR ENCIMA de lo que salió
  conteo_menos: number; // faltante del conteo: aparte, no suma
  consumo_real: number; // abastecido − conteo_mas
  promedio_semanal: number;
  precio_vigente: number | null;
  costo: number | null;
}

// Vista POR ÁREA: lo que recibió cada área neto de lo que devolvió. Sin corrección del
// conteo: el conteo es del depósito y no dice a qué área corresponde (J, 17/12).
export interface ConsumoRealArea {
  producto_3c: string;
  producto_nombre: string | null;
  unidad_base: string | null;
  area_dep_3c: number;
  area_nombre: string | null;
  salidas: number;
  devoluciones: number;
  neto: number;
  promedio_semanal: number;
  costo: number | null;
}

export interface ConsumoReal {
  desde: string; // lunes
  hasta: string; // domingo
  semanas: number;
  costo_total: number; // del consumo real (vista por producto)
  por_producto: ConsumoRealProducto[];
  por_area: ConsumoRealArea[];
}

/** Lleva [desde, hasta] a semanas enteras: del lunes de `desde` al domingo de `hasta`. */
export function semanasEnteras(desde: string, hasta: string): { desde: string; hasta: string; semanas: number } {
  const lunes = lunesDe(desde);
  const domingo = sumarDias(lunesDe(hasta), 6);
  const dias = Math.round((Date.parse(domingo) - Date.parse(lunes)) / 86_400_000) + 1; // múltiplo de 7
  return { desde: lunes, hasta: domingo, semanas: dias / 7 };
}

export async function obtenerConsumoReal(filtros: { desde: string; hasta: string }): Promise<ConsumoReal> {
  const { desde, hasta, semanas } = semanasEnteras(filtros.desde, filtros.hasta);
  const [movs, ajustes] = await Promise.all([abastecidoPorSemana(desde, hasta), ajustesFabricaPorSemana(desde, hasta)]);

  // Neto por (semana, producto) sumando todas las áreas → entra a la corrección.
  const netoSemana = new Map<string, { semana: string; producto3c: string; abastecido: number }>();
  const porProducto = new Map<string, { salidas: number; devoluciones: number }>();
  const porArea = new Map<string, { producto3c: string; areaDep3c: number; salidas: number; devoluciones: number }>();
  for (const m of movs) {
    const sal = Number(m.salidas);
    const dev = Number(m.devoluciones);
    const kS = `${m.semana}|${m.producto_3c}`;
    const n = netoSemana.get(kS) ?? { semana: m.semana, producto3c: m.producto_3c, abastecido: 0 };
    n.abastecido += sal - dev;
    netoSemana.set(kS, n);
    const p = porProducto.get(m.producto_3c) ?? { salidas: 0, devoluciones: 0 };
    p.salidas += sal;
    p.devoluciones += dev;
    porProducto.set(m.producto_3c, p);
    const kA = `${m.producto_3c}|${m.area_dep_3c}`;
    const a = porArea.get(kA) ?? { producto3c: m.producto_3c, areaDep3c: m.area_dep_3c, salidas: 0, devoluciones: 0 };
    a.salidas += sal;
    a.devoluciones += dev;
    porArea.set(kA, a);
  }

  const semanal = corregirPorConteo(
    [...netoSemana.values()],
    ajustes.map((a) => ({ semana: a.semana, producto3c: a.producto_3c, positivo: Number(a.positivo), negativo: Number(a.negativo) })),
  );
  const corr = new Map<string, { abastecido: number; conteoMas: number; conteoSinExplicar: number; conteoMenos: number; consumoReal: number }>();
  for (const w of semanal) {
    const c = corr.get(w.producto3c) ?? { abastecido: 0, conteoMas: 0, conteoSinExplicar: 0, conteoMenos: 0, consumoReal: 0 };
    c.abastecido += w.abastecido;
    c.conteoMas += w.conteoMas;
    c.conteoSinExplicar += w.conteoSinExplicar;
    c.conteoMenos += w.conteoMenos;
    c.consumoReal += w.consumoReal;
    corr.set(w.producto3c, c);
  }

  const codigos = [...new Set([...corr.keys(), ...porProducto.keys()])];
  const [info, areas] = await Promise.all([infoProductos(codigos), nombresAreas()]);
  const prod = new Map(info.map((p) => [p.producto_3c, p]));
  const area = new Map(areas.map((a) => [a.dep_id_3c, a.nombre]));
  const precioDe = (codigo: string): number | null => {
    const v = prod.get(codigo)?.precio_vigente;
    return v == null ? null : Number(v);
  };

  let costoTotal = 0;
  const por_producto: ConsumoRealProducto[] = codigos
    .map((codigo) => {
      const c = corr.get(codigo) ?? { abastecido: 0, conteoMas: 0, conteoSinExplicar: 0, conteoMenos: 0, consumoReal: 0 };
      const mv = porProducto.get(codigo) ?? { salidas: 0, devoluciones: 0 };
      const precio = precioDe(codigo);
      const costo = precio === null ? null : r2(c.consumoReal * precio);
      if (costo !== null) costoTotal += costo;
      const p = prod.get(codigo);
      return {
        producto_3c: codigo,
        producto_nombre: p?.nombre ?? null,
        unidad_base: p?.unidad_base ?? null,
        salidas: r3(mv.salidas),
        devoluciones: r3(mv.devoluciones),
        abastecido: r3(c.abastecido),
        conteo_mas: r3(c.conteoMas),
        conteo_sin_explicar: r3(c.conteoSinExplicar),
        conteo_menos: r3(c.conteoMenos),
        consumo_real: r3(c.consumoReal),
        promedio_semanal: r3(c.consumoReal / semanas),
        precio_vigente: precio,
        costo,
      };
    })
    .sort((x, y) => (x.producto_nombre ?? '').localeCompare(y.producto_nombre ?? ''));

  const por_area: ConsumoRealArea[] = [...porArea.values()]
    .map((a) => {
      const neto = Math.max(0, a.salidas - a.devoluciones);
      const precio = precioDe(a.producto3c);
      const p = prod.get(a.producto3c);
      return {
        producto_3c: a.producto3c,
        producto_nombre: p?.nombre ?? null,
        unidad_base: p?.unidad_base ?? null,
        area_dep_3c: a.areaDep3c,
        area_nombre: area.get(a.areaDep3c) ?? null,
        salidas: r3(a.salidas),
        devoluciones: r3(a.devoluciones),
        neto: r3(neto),
        promedio_semanal: r3(neto / semanas),
        costo: precio === null ? null : r2(neto * precio),
      };
    })
    .sort((x, y) => (x.producto_nombre ?? '').localeCompare(y.producto_nombre ?? '') || y.neto - x.neto);

  return { desde, hasta, semanas, costo_total: r2(costoTotal), por_producto, por_area };
}

// ── ALERTAS ──────────────────────────────────────────────────────────────────

export interface AlertaItem {
  fecha: string;
  producto_3c: string;
  producto_nombre: string | null;
  unidad_base: string | null;
  area_dep_3c: number;
  area_nombre: string | null;
  cantidad: number;
  mediana: number;
  veces: number;
  muestras: number;
  // Lo que se fue por encima de lo normal, en plata: (cantidad − mediana) × precio vigente.
  // Ordena la lista por lo que importa: 6 yerbas contra 1 es 6× pero no mueve la aguja.
  exceso_valor: number | null;
  revision: { nota: string | null; revisado_por: string | null; revisado_en: string } | null;
}

export interface Alertas {
  desde: string;
  hasta: string;
  // La regla, para que la pantalla la diga sin repetir los números.
  regla: { factor: number; ventana_dias: number; min_muestras: number };
  pendientes: number;
  items: AlertaItem[];
}

export async function obtenerAlertas(filtros: { desde: string; hasta: string }): Promise<Alertas> {
  const { desde, hasta } = filtros;
  // La serie trae también las 8 semanas anteriores: son los antecedentes del primer día.
  const [serie, revisiones] = await Promise.all([
    abastecimientoDiario(sumarDias(desde, -ALERTA_VENTANA_DIAS), hasta),
    revisionesAlerta(desde, hasta),
  ]);
  const alertas = detectarAlertas(
    serie.map((s) => ({ fecha: s.fecha, producto3c: s.producto_3c, areaDep3c: s.area_dep_3c, cantidad: Number(s.cantidad) })),
    desde,
    hasta,
  );

  const [info, areas] = await Promise.all([infoProductos([...new Set(alertas.map((a) => a.producto3c))]), nombresAreas()]);
  const prod = new Map(info.map((p) => [p.producto_3c, p]));
  const area = new Map(areas.map((a) => [a.dep_id_3c, a.nombre]));
  const rev = new Map(revisiones.map((r) => [`${r.fecha}|${r.area_dep_3c}|${r.producto_3c}`, r]));

  const items: AlertaItem[] = alertas.map((a) => {
    const p = prod.get(a.producto3c);
    const r = rev.get(`${a.fecha}|${a.areaDep3c}|${a.producto3c}`);
    return {
      fecha: a.fecha,
      producto_3c: a.producto3c,
      producto_nombre: p?.nombre ?? null,
      unidad_base: p?.unidad_base ?? null,
      area_dep_3c: a.areaDep3c,
      area_nombre: area.get(a.areaDep3c) ?? null,
      cantidad: a.cantidad,
      mediana: a.mediana,
      veces: a.veces,
      muestras: a.muestras,
      exceso_valor: p?.precio_vigente == null ? null : r2((a.cantidad - a.mediana) * Number(p.precio_vigente)),
      revision: r ? { nota: r.nota, revisado_por: r.revisado_por, revisado_en: r.revisado_en } : null,
    };
  });

  return {
    desde,
    hasta,
    regla: { factor: ALERTA_FACTOR, ventana_dias: ALERTA_VENTANA_DIAS, min_muestras: ALERTA_MIN_MUESTRAS },
    pendientes: items.filter((i) => !i.revision).length,
    items,
  };
}
