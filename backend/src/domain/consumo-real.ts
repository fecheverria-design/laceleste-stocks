// ─────────────────────────────────────────────────────────────────────────────
// CONSUMO REAL y ALERTA DE ABASTECIMIENTO ATÍPICO — lógica pura (sin DB), testeada en
// tests/consumo-real.test.ts. Pedido de J 2026-10-22; reglas corregidas por J el 17/12.
//
// El problema: el consumo se mide por lo que sale de FABRICA a las áreas (RINT). Si el
// depósito carga 5000 en vez de 500, el conteo del domingo lo encuentra de más en FABRICA y
// lo ajusta (positivo, contra el balde 101): sin corregir, el consumo queda inflado.
//
// Las reglas (J, 17/12):
//   · Vale SOLO el conteo del domingo DEL DEPÓSITO (FABRICA). Los conteos de las áreas se
//     hacen mal y no se usan; los ajustes sueltos de mitad de semana tampoco.
//   · La corrección es POR PRODUCTO, en total: el conteo es del depósito y no dice a qué
//     área (ni a qué remito) corresponde lo que sobró, así que NO se reparte entre áreas.
//   · consumo real = abastecido neto (salidas − devoluciones de las áreas) − conteo de más.
//     Tope en 0: si el conteo encontró más de lo que salió, el resto queda a la vista como
//     `conteoSinExplicar` (suele ser una recepción mal cargada, no consumo).
//   · El faltante del conteo (ajuste negativo) se muestra aparte y NO suma al consumo.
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
  abastecido: number; // neto de todas las áreas: salidas − devoluciones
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
  abastecido: number;
  conteoMas: number; // lo que el conteo encontró de más y se descuenta (≤ abastecido)
  conteoSinExplicar: number; // lo que el conteo encontró de más POR ENCIMA de lo que salió
  conteoMenos: number; // faltante del conteo: aparte, no suma
  consumoReal: number; // abastecido − conteoMas
}

/**
 * Corrige el abastecido de cada (semana, producto) con el conteo del domingo del depósito.
 * Incluye también las semanas con conteo y sin abastecimientos (consumo 0), para que el
 * faltante o el sobrante de esas semanas quede a la vista en su producto.
 */
export function corregirPorConteo(abastecidos: AbastecidoSemana[], ajustes: AjusteSemana[]): ConsumoRealSemana[] {
  const clave = (semana: string, producto: string): string => `${semana}|${producto}`;
  const filas = new Map<string, { semana: string; producto3c: string; abastecido: number; positivo: number; negativo: number }>();
  const fila = (semana: string, producto3c: string) => {
    const k = clave(semana, producto3c);
    let f = filas.get(k);
    if (!f) filas.set(k, (f = { semana, producto3c, abastecido: 0, positivo: 0, negativo: 0 }));
    return f;
  };
  for (const a of abastecidos) fila(a.semana, a.producto3c).abastecido += a.abastecido;
  for (const aj of ajustes) {
    const f = fila(aj.semana, aj.producto3c);
    f.positivo += aj.positivo;
    f.negativo += aj.negativo;
  }

  const salida: ConsumoRealSemana[] = [];
  for (const f of filas.values()) {
    const abastecido = Math.max(0, f.abastecido); // una semana con más devolución que salida no es consumo negativo
    if (abastecido === 0 && f.positivo === 0 && f.negativo === 0) continue;
    const conteoMas = Math.min(f.positivo, abastecido);
    salida.push({
      semana: f.semana,
      producto3c: f.producto3c,
      abastecido: r3(abastecido),
      conteoMas: r3(conteoMas),
      conteoSinExplicar: r3(f.positivo - conteoMas),
      conteoMenos: r3(f.negativo),
      consumoReal: r3(abastecido - conteoMas),
    });
  }
  salida.sort((a, b) => a.semana.localeCompare(b.semana) || a.producto3c.localeCompare(b.producto3c));
  return salida;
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
