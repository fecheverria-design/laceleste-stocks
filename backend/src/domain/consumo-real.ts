// ─────────────────────────────────────────────────────────────────────────────
// CONSUMO REAL y ALERTA DE ABASTECIMIENTO ATÍPICO — lógica pura (sin DB), testeada en
// tests/consumo-real.test.ts. Pedido de J 2026-10-22, diseño validado con datos el 17/12.
//
// El problema: el consumo se mide por lo que sale de FABRICA a cada área (RINT). Si el
// depósito carga 5000 en vez de 500, el conteo del domingo lo devuelve con un ajuste
// POSITIVO y, sin corregir, el consumo queda inflado.
//
// Las reglas (decisiones de J):
//   · El ajuste POSITIVO de FABRICA de la semana se descuenta del abastecido, REPARTIDO
//     entre las áreas en proporción a lo que se le abasteció a cada una esa semana.
//   · El ajuste NEGATIVO (faltante del conteo) NO se suma al consumo: se muestra aparte,
//     repartido igual.
//   · Tope: lo devuelto a un área nunca supera lo que se le abasteció. Si el ajuste es más
//     grande que todo lo abastecido, el exceso no es una corrección del consumo (es otra
//     cosa: una recepción mal cargada, un conteo anterior) y queda como `sin_repartir`.
//
// La semana es lunes→domingo. El conteo se hace el domingo, pero a veces se carga en 3c el
// LUNES (medido: 12/10, 26/10, 09/11): por eso el ajuste se asigna a la semana de
// `fecha − 1 día` → el del lunes cuenta en la semana que terminó el domingo anterior.
// ─────────────────────────────────────────────────────────────────────────────

/** Lunes (YYYY-MM-DD) de la semana de una fecha YYYY-MM-DD. */
export function lunesDe(fecha: string): string {
  const d = new Date(`${fecha}T00:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7; // 0 = lunes
  d.setUTCDate(d.getUTCDate() - dow);
  return d.toISOString().slice(0, 10);
}

/** Semana a la que pertenece un AJUSTE: la de `fecha − 1 día` (ver cabecera). */
export function semanaDelAjuste(fecha: string): string {
  return lunesDe(sumarDias(fecha, -1));
}

export function sumarDias(fecha: string, dias: number): string {
  const d = new Date(`${fecha}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

const r3 = (n: number): number => Math.round(n * 1000) / 1000;

export interface AbastecidoSemana {
  semana: string; // lunes YYYY-MM-DD
  producto3c: string;
  areaDep3c: number;
  abastecido: number;
}

export interface AjusteSemana {
  semana: string; // lunes YYYY-MM-DD (ya corrida con semanaDelAjuste)
  producto3c: string;
  positivo: number; // 101 → FABRICA (el conteo encontró de más)
  negativo: number; // FABRICA → 101 (el conteo encontró de menos)
}

export interface ConsumoRealSemana {
  semana: string;
  producto3c: string;
  areaDep3c: number;
  abastecido: number;
  devuelto: number; // parte del ajuste positivo que le toca al área (≤ abastecido)
  faltante: number; // parte del ajuste negativo que le toca al área (aparte, no suma)
  consumoReal: number; // abastecido − devuelto
}

export interface AjusteSinRepartir {
  semana: string;
  producto3c: string;
  positivo: number; // exceso del ajuste positivo sobre todo lo abastecido
  negativo: number; // faltante de una semana sin abastecimientos (no hay a quién asignarlo)
}

/**
 * Reparte los ajustes de FABRICA de cada (semana, producto) entre las áreas abastecidas,
 * en proporción a lo abastecido. Devuelve el detalle por área y lo que no se pudo repartir.
 */
export function repartirAjustes(
  abastecidos: AbastecidoSemana[],
  ajustes: AjusteSemana[],
): { items: ConsumoRealSemana[]; sinRepartir: AjusteSinRepartir[] } {
  const clave = (semana: string, producto: string): string => `${semana}|${producto}`;

  const porGrupo = new Map<string, AbastecidoSemana[]>();
  for (const a of abastecidos) {
    if (a.abastecido <= 0) continue;
    const k = clave(a.semana, a.producto3c);
    const g = porGrupo.get(k);
    if (g) g.push(a);
    else porGrupo.set(k, [a]);
  }
  const ajustePorGrupo = new Map<string, AjusteSemana>();
  for (const aj of ajustes) {
    const k = clave(aj.semana, aj.producto3c);
    const prev = ajustePorGrupo.get(k);
    ajustePorGrupo.set(k, {
      semana: aj.semana,
      producto3c: aj.producto3c,
      positivo: (prev?.positivo ?? 0) + aj.positivo,
      negativo: (prev?.negativo ?? 0) + aj.negativo,
    });
  }

  const items: ConsumoRealSemana[] = [];
  const sinRepartir: AjusteSinRepartir[] = [];

  for (const [k, grupo] of porGrupo) {
    const total = grupo.reduce((s, a) => s + a.abastecido, 0);
    const aj = ajustePorGrupo.get(k);
    const positivo = aj?.positivo ?? 0;
    const negativo = aj?.negativo ?? 0;
    // Tope: no se puede devolver más de lo que salió.
    const positivoRepartible = Math.min(positivo, total);
    for (const a of grupo) {
      const parte = a.abastecido / total;
      const devuelto = r3(positivoRepartible * parte);
      items.push({
        semana: a.semana,
        producto3c: a.producto3c,
        areaDep3c: a.areaDep3c,
        abastecido: r3(a.abastecido),
        devuelto,
        faltante: r3(negativo * parte),
        consumoReal: r3(a.abastecido - devuelto),
      });
    }
    if (positivo > total) {
      sinRepartir.push({ semana: grupo[0]!.semana, producto3c: grupo[0]!.producto3c, positivo: r3(positivo - total), negativo: 0 });
    }
    ajustePorGrupo.delete(k);
  }

  // Ajustes de semanas sin ningún abastecimiento de ese producto: no hay a quién asignarlos.
  for (const aj of ajustePorGrupo.values()) {
    if (aj.positivo <= 0 && aj.negativo <= 0) continue;
    sinRepartir.push({ semana: aj.semana, producto3c: aj.producto3c, positivo: r3(aj.positivo), negativo: r3(aj.negativo) });
  }

  items.sort((a, b) => a.semana.localeCompare(b.semana) || a.producto3c.localeCompare(b.producto3c) || a.areaDep3c - b.areaDep3c);
  sinRepartir.sort((a, b) => a.semana.localeCompare(b.semana) || a.producto3c.localeCompare(b.producto3c));
  return { items, sinRepartir };
}

// ── ALERTA ───────────────────────────────────────────────────────────────────
// Un abastecimiento = lo que salió de FABRICA a un área de un producto en UN día. Es
// atípico si supera FACTOR × la mediana de los abastecimientos de ese producto→área en las
// VENTANA_DIAS anteriores (sin contar el día). Con menos de MIN_MUESTRAS antecedentes no se
// juzga: un producto que se mueve poco daría alertas por cualquier cosa.

export const ALERTA_FACTOR = 3; // decisión de J
export const ALERTA_VENTANA_DIAS = 56; // 8 semanas, decisión de J
export const ALERTA_MIN_MUESTRAS = 4;

export interface AbastecimientoDia {
  fecha: string;
  producto3c: string;
  areaDep3c: number;
  cantidad: number;
}

export interface Alerta {
  fecha: string;
  producto3c: string;
  areaDep3c: number;
  cantidad: number;
  mediana: number;
  veces: number; // cantidad / mediana
  muestras: number;
}

export function mediana(valores: number[]): number {
  if (valores.length === 0) return 0;
  const v = [...valores].sort((a, b) => a - b);
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m]! : (v[m - 1]! + v[m]!) / 2;
}

/**
 * Detecta los abastecimientos atípicos con fecha en [desde, hasta]. `serie` tiene que traer
 * también las VENTANA_DIAS anteriores a `desde`, que son los antecedentes.
 */
export function detectarAlertas(
  serie: AbastecimientoDia[],
  desde: string,
  hasta: string,
  opts: { factor?: number; ventanaDias?: number; minMuestras?: number } = {},
): Alerta[] {
  const factor = opts.factor ?? ALERTA_FACTOR;
  const ventana = opts.ventanaDias ?? ALERTA_VENTANA_DIAS;
  const minMuestras = opts.minMuestras ?? ALERTA_MIN_MUESTRAS;

  // Un valor por (producto, área, día): si llegan varias filas del mismo día, se suman.
  const porCaso = new Map<string, Map<string, number>>();
  for (const s of serie) {
    if (s.cantidad <= 0) continue;
    const k = `${s.producto3c}|${s.areaDep3c}`;
    let dias = porCaso.get(k);
    if (!dias) porCaso.set(k, (dias = new Map()));
    dias.set(s.fecha, (dias.get(s.fecha) ?? 0) + s.cantidad);
  }

  const alertas: Alerta[] = [];
  for (const [k, dias] of porCaso) {
    const [producto3c, area] = k.split('|') as [string, string];
    const orden = [...dias.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    for (const [fecha, cantidad] of orden) {
      if (fecha < desde || fecha > hasta) continue;
      const piso = sumarDias(fecha, -ventana);
      const previos = orden.filter(([f]) => f >= piso && f < fecha).map(([, c]) => c);
      if (previos.length < minMuestras) continue;
      const med = mediana(previos);
      if (med > 0 && cantidad > factor * med) {
        alertas.push({
          fecha,
          producto3c,
          areaDep3c: Number(area),
          cantidad: r3(cantidad),
          mediana: r3(med),
          veces: Math.round((cantidad / med) * 10) / 10,
          muestras: previos.length,
        });
      }
    }
  }
  alertas.sort((a, b) => b.fecha.localeCompare(a.fecha) || b.veces - a.veces);
  return alertas;
}
