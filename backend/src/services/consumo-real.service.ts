import {
  ALERTA_FACTOR,
  ALERTA_MIN_MUESTRAS,
  ALERTA_VENTANA_DIAS,
  detectarAlertas,
  lunesDe,
  repartirAjustes,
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

export interface ConsumoRealItem {
  producto_3c: string;
  producto_nombre: string | null;
  unidad_base: string | null;
  area_dep_3c: number;
  area_nombre: string | null;
  abastecido: number;
  devuelto: number; // corregido por el ajuste positivo del conteo
  consumo_real: number;
  faltante: number; // ajuste negativo del conteo: aparte, no suma
  promedio_semanal: number; // del consumo real
  precio_vigente: number | null;
  costo: number | null; // consumo_real × precio_vigente
}

export interface SinRepartirItem {
  producto_3c: string;
  producto_nombre: string | null;
  unidad_base: string | null;
  positivo: number;
  negativo: number;
}

export interface ConsumoReal {
  desde: string; // lunes
  hasta: string; // domingo
  semanas: number;
  costo_total: number;
  items: ConsumoRealItem[];
  sin_repartir: SinRepartirItem[];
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
  const [abast, ajustes] = await Promise.all([abastecidoPorSemana(desde, hasta), ajustesFabricaPorSemana(desde, hasta)]);

  const { items, sinRepartir } = repartirAjustes(
    abast.map((a) => ({ semana: a.semana, producto3c: a.producto_3c, areaDep3c: a.area_dep_3c, abastecido: Number(a.abastecido) })),
    ajustes.map((a) => ({ semana: a.semana, producto3c: a.producto_3c, positivo: Number(a.positivo), negativo: Number(a.negativo) })),
  );

  // Suma del período por (producto, área).
  const acum = new Map<string, { producto3c: string; areaDep3c: number; abastecido: number; devuelto: number; faltante: number; consumoReal: number }>();
  for (const i of items) {
    const k = `${i.producto3c}|${i.areaDep3c}`;
    const a = acum.get(k) ?? { producto3c: i.producto3c, areaDep3c: i.areaDep3c, abastecido: 0, devuelto: 0, faltante: 0, consumoReal: 0 };
    a.abastecido += i.abastecido;
    a.devuelto += i.devuelto;
    a.faltante += i.faltante;
    a.consumoReal += i.consumoReal;
    acum.set(k, a);
  }
  const sinRep = new Map<string, { positivo: number; negativo: number }>();
  for (const s of sinRepartir) {
    const a = sinRep.get(s.producto3c) ?? { positivo: 0, negativo: 0 };
    a.positivo += s.positivo;
    a.negativo += s.negativo;
    sinRep.set(s.producto3c, a);
  }

  const codigos = [...new Set([...[...acum.values()].map((a) => a.producto3c), ...sinRep.keys()])];
  const [info, areas] = await Promise.all([infoProductos(codigos), nombresAreas()]);
  const prod = new Map(info.map((p) => [p.producto_3c, p]));
  const area = new Map(areas.map((a) => [a.dep_id_3c, a.nombre]));

  let costoTotal = 0;
  const salida: ConsumoRealItem[] = [...acum.values()].map((a) => {
    const p = prod.get(a.producto3c);
    const precio = p?.precio_vigente == null ? null : Number(p.precio_vigente);
    const costo = precio === null ? null : r2(a.consumoReal * precio);
    if (costo !== null) costoTotal += costo;
    return {
      producto_3c: a.producto3c,
      producto_nombre: p?.nombre ?? null,
      unidad_base: p?.unidad_base ?? null,
      area_dep_3c: a.areaDep3c,
      area_nombre: area.get(a.areaDep3c) ?? null,
      abastecido: r3(a.abastecido),
      devuelto: r3(a.devuelto),
      consumo_real: r3(a.consumoReal),
      faltante: r3(a.faltante),
      promedio_semanal: r3(a.consumoReal / semanas),
      precio_vigente: precio,
      costo,
    };
  });
  salida.sort((x, y) => (x.producto_nombre ?? '').localeCompare(y.producto_nombre ?? '') || y.consumo_real - x.consumo_real);

  return {
    desde,
    hasta,
    semanas,
    costo_total: r2(costoTotal),
    items: salida,
    sin_repartir: [...sinRep.entries()]
      .map(([codigo, s]) => {
        const p = prod.get(codigo);
        return {
          producto_3c: codigo,
          producto_nombre: p?.nombre ?? null,
          unidad_base: p?.unidad_base ?? null,
          positivo: r3(s.positivo),
          negativo: r3(s.negativo),
        };
      })
      .sort((x, y) => (x.producto_nombre ?? '').localeCompare(y.producto_nombre ?? '')),
  };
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
