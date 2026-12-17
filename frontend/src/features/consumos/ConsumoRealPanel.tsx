import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiGet } from '../../shared/api/client';
import type { ConsumoReal } from '../../shared/api/types';

// ─────────────────────────────────────────────────────────────────────────────
// Consumo REAL (reglas de J, 17/12):
//   · POR PRODUCTO: abastecido (salidas − devoluciones de las áreas) menos lo que el CONTEO
//     DEL DOMINGO DEL DEPÓSITO encontró de más. El faltante del conteo va aparte, no suma.
//   · POR ÁREA: lo que recibió cada área neto de lo que devolvió. Sin corrección: el conteo es
//     del depósito y no dice a qué área corresponde.
// Se elige por SEMANAS (lunes→domingo): con fechas sueltas, un domingo→sábado tocaba dos
// semanas y sumaba las dos. La cuenta está en backend domain/consumo-real.ts.
// ─────────────────────────────────────────────────────────────────────────────

const nf = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 1 });
const ars0 = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 });
const inputCls =
  'rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-sky-500 focus:ring-1 focus:ring-sky-500';

// Semanas lunes→domingo, de la más reciente a la más vieja. La en curso se ofrece pero
// avisa: todavía no tiene su conteo del domingo.
const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const ddmm = (s: string) => `${s.slice(8, 10)}/${s.slice(5, 7)}`;
// "07/12 al 13/12/2026"; si la semana cruza el año, con el año en las dos puntas.
const rango = (lunes: string, domingo: string) =>
  lunes.slice(0, 4) === domingo.slice(0, 4)
    ? `${ddmm(lunes)} al ${ddmm(domingo)}/${domingo.slice(0, 4)}`
    : `${ddmm(lunes)}/${lunes.slice(0, 4)} al ${ddmm(domingo)}/${domingo.slice(0, 4)}`;
function semanas(cuantas: number): { lunes: string; domingo: string }[] {
  const hoy = new Date();
  const lunes = new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate() - ((hoy.getDay() + 6) % 7));
  return Array.from({ length: cuantas }, (_, i) => {
    const l = new Date(lunes.getFullYear(), lunes.getMonth(), lunes.getDate() - 7 * i);
    const d = new Date(l.getFullYear(), l.getMonth(), l.getDate() + 6);
    return { lunes: iso(l), domingo: iso(d) };
  });
}
const SEMANAS = semanas(52);

type Vista = 'producto' | 'area';

export function ConsumoRealPanel() {
  // Default: las 8 semanas completas anteriores a la actual.
  const [desde, setDesde] = useState(SEMANAS[8]!.lunes);
  const [hasta, setHasta] = useState(SEMANAS[1]!.domingo);
  const [vista, setVista] = useState<Vista>('producto');
  const [texto, setTexto] = useState('');
  const [area, setArea] = useState('');
  const [soloConteo, setSoloConteo] = useState(false);

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['consumos-real', desde, hasta],
    queryFn: () => apiGet<ConsumoReal>(`/api/consumos/real?desde=${desde}&hasta=${hasta}`),
  });

  const q = texto.trim().toLowerCase();

  const productos = useMemo(
    () =>
      (data?.por_producto ?? []).filter(
        (p) =>
          (!soloConteo || p.conteo_mas > 0 || p.conteo_menos > 0 || p.conteo_sin_explicar > 0) &&
          (!q || (p.producto_nombre ?? '').toLowerCase().includes(q) || p.producto_3c.toLowerCase().includes(q)),
      ),
    [data, soloConteo, q],
  );
  const areas = useMemo(
    () =>
      (data?.por_area ?? []).filter(
        (a) =>
          (!area || String(a.area_dep_3c) === area) &&
          (!q || (a.producto_nombre ?? '').toLowerCase().includes(q) || a.producto_3c.toLowerCase().includes(q)),
      ),
    [data, area, q],
  );
  const areaOpts = useMemo(() => {
    const m = new Map<number, string>();
    for (const a of data?.por_area ?? []) m.set(a.area_dep_3c, a.area_nombre ?? `Depósito ${a.area_dep_3c}`);
    return [...m.entries()].sort((x, y) => x[1].localeCompare(y[1]));
  }, [data]);

  const costo =
    vista === 'producto'
      ? productos.reduce((s, p) => s + (p.costo ?? 0), 0)
      : areas.reduce((s, a) => s + (a.costo ?? 0), 0);
  const incluyeEnCurso = hasta >= SEMANAS[0]!.lunes;

  return (
    <section className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold">Consumo real</h2>
          <p className="text-sm text-slate-500">
            {data
              ? `Semanas del ${rango(data.desde, data.hasta)} (${data.semanas} sem) · costo ${ars0.format(costo)}`
              : 'Cargando…'}
          </p>
          <p className="mt-1 max-w-3xl text-xs text-slate-500">
            {vista === 'producto'
              ? 'Por producto: lo que salió a las áreas, menos lo que devolvieron, menos lo que el conteo del domingo del depósito encontró de más. El faltante del conteo va aparte y no se suma.'
              : 'Por área: lo que recibió cada área menos lo que devolvió. Sin la corrección del conteo, que es del depósito y no dice a qué área corresponde.'}
          </p>
          {incluyeEnCurso && (
            <p className="mt-1 text-xs text-amber-700">La semana en curso todavía no tiene su conteo del domingo.</p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex overflow-hidden rounded-lg border border-slate-300 text-sm">
            {(['producto', 'area'] as const).map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => setVista(v)}
                className={`px-3 py-2 ${vista === v ? 'bg-sky-600 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'}`}
              >
                {v === 'producto' ? 'Por producto' : 'Por área'}
              </button>
            ))}
          </div>
          <input type="search" className={inputCls} placeholder="Buscar producto…" value={texto} onChange={(e) => setTexto(e.target.value)} />
          {vista === 'producto' ? (
            <label className="flex items-center gap-1 text-sm text-slate-500">
              <input type="checkbox" checked={soloConteo} onChange={(e) => setSoloConteo(e.target.checked)} />
              Solo con conteo
            </label>
          ) : (
            <select className={inputCls} value={area} onChange={(e) => setArea(e.target.value)}>
              <option value="">Todas las áreas</option>
              {areaOpts.map(([id, nombre]) => (
                <option key={id} value={id}>
                  {nombre}
                </option>
              ))}
            </select>
          )}
          <label className="flex items-center gap-1 text-sm text-slate-500">
            Desde la semana del
            <select
              className={inputCls}
              value={desde}
              onChange={(e) => {
                setDesde(e.target.value);
                if (e.target.value > hasta) setHasta(SEMANAS.find((s) => s.lunes === e.target.value)!.domingo);
              }}
            >
              {SEMANAS.map((s) => (
                <option key={s.lunes} value={s.lunes}>
                  {rango(s.lunes, s.domingo)}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1 text-sm text-slate-500">
            hasta la del
            <select className={inputCls} value={hasta} onChange={(e) => setHasta(e.target.value)}>
              {SEMANAS.filter((s) => s.lunes >= desde).map((s) => (
                <option key={s.domingo} value={s.domingo}>
                  {rango(s.lunes, s.domingo)}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {isError && <p className="rounded-lg bg-rose-50 px-4 py-3 text-sm text-rose-700">Error: {(error as Error).message}</p>}
      {isLoading && <p className="text-slate-500">Cargando consumo real…</p>}

      {data && vista === 'producto' && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500">
                <th className="px-4 py-3 font-medium">Producto</th>
                <th className="px-4 py-3 text-right font-medium">Salió a áreas</th>
                <th className="px-4 py-3 text-right font-medium">Devolvieron</th>
                <th className="px-4 py-3 text-right font-medium" title="Lo que el conteo del domingo del depósito encontró de más">
                  Conteo: de más
                </th>
                <th className="px-4 py-3 text-right font-medium">Consumo real</th>
                <th className="px-4 py-3 text-right font-medium">Prom. semanal</th>
                <th className="px-4 py-3 text-right font-medium" title="Lo que el conteo del domingo encontró de menos. No se suma al consumo.">
                  Conteo: faltante
                </th>
                <th className="px-4 py-3 font-medium">Unidad</th>
                <th className="px-4 py-3 text-right font-medium">Costo</th>
              </tr>
            </thead>
            <tbody>
              {productos.length === 0 && (
                <tr>
                  <td colSpan={9} className="px-4 py-6 text-slate-500">
                    Sin datos para este filtro.
                  </td>
                </tr>
              )}
              {productos.map((p) => (
                <tr key={p.producto_3c} className="border-b border-slate-100 last:border-0">
                  <td className="px-4 py-2 text-slate-700">
                    <span className="mr-1.5 font-mono text-xs text-slate-400">{p.producto_3c}</span>
                    {p.producto_nombre ?? '(sin alta)'}
                  </td>
                  <td className="px-4 py-2 text-right tabular-nums text-slate-500">{nf.format(p.salidas)}</td>
                  <td className="px-4 py-2 text-right tabular-nums text-slate-500">{p.devoluciones > 0 ? `−${nf.format(p.devoluciones)}` : ''}</td>
                  <td className="px-4 py-2 text-right tabular-nums text-amber-700">
                    {p.conteo_mas > 0 ? `−${nf.format(p.conteo_mas)}` : ''}
                    {p.conteo_sin_explicar > 0 && (
                      <span
                        className="ml-1 cursor-help rounded bg-amber-100 px-1 text-xs"
                        title="El conteo encontró más de lo que salió en la semana: ese resto no se descuenta (no puede haber consumo negativo). Suele ser una recepción mal cargada en 3c."
                      >
                        +{nf.format(p.conteo_sin_explicar)} sin explicar
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-2 text-right font-medium tabular-nums text-slate-900">{nf.format(p.consumo_real)}</td>
                  <td className="px-4 py-2 text-right tabular-nums text-slate-700">{nf.format(p.promedio_semanal)}</td>
                  <td className="px-4 py-2 text-right tabular-nums text-rose-700">{p.conteo_menos > 0 ? nf.format(p.conteo_menos) : ''}</td>
                  <td className="px-4 py-2 text-slate-500">{p.unidad_base}</td>
                  <td className="px-4 py-2 text-right tabular-nums text-slate-700">
                    {p.costo == null ? <span className="text-slate-400">s/precio</span> : ars0.format(p.costo)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data && vista === 'area' && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500">
                <th className="px-4 py-3 font-medium">Producto</th>
                <th className="px-4 py-3 font-medium">Área</th>
                <th className="px-4 py-3 text-right font-medium">Recibió</th>
                <th className="px-4 py-3 text-right font-medium">Devolvió</th>
                <th className="px-4 py-3 text-right font-medium">Neto</th>
                <th className="px-4 py-3 text-right font-medium">Prom. semanal</th>
                <th className="px-4 py-3 font-medium">Unidad</th>
                <th className="px-4 py-3 text-right font-medium">Costo</th>
              </tr>
            </thead>
            <tbody>
              {areas.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-4 py-6 text-slate-500">
                    Sin datos para este filtro.
                  </td>
                </tr>
              )}
              {areas.map((a) => (
                <tr key={`${a.producto_3c}-${a.area_dep_3c}`} className="border-b border-slate-100 last:border-0">
                  <td className="px-4 py-2 text-slate-700">
                    <span className="mr-1.5 font-mono text-xs text-slate-400">{a.producto_3c}</span>
                    {a.producto_nombre ?? '(sin alta)'}
                  </td>
                  <td className="px-4 py-2 text-slate-600">{a.area_nombre ?? a.area_dep_3c}</td>
                  <td className="px-4 py-2 text-right tabular-nums text-slate-500">{nf.format(a.salidas)}</td>
                  <td className="px-4 py-2 text-right tabular-nums text-slate-500">{a.devoluciones > 0 ? `−${nf.format(a.devoluciones)}` : ''}</td>
                  <td className="px-4 py-2 text-right font-medium tabular-nums text-slate-900">{nf.format(a.neto)}</td>
                  <td className="px-4 py-2 text-right tabular-nums text-slate-700">{nf.format(a.promedio_semanal)}</td>
                  <td className="px-4 py-2 text-slate-500">{a.unidad_base}</td>
                  <td className="px-4 py-2 text-right tabular-nums text-slate-700">
                    {a.costo == null ? <span className="text-slate-400">s/precio</span> : ars0.format(a.costo)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
