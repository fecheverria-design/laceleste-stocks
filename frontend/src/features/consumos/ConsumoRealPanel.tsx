import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiGet } from '../../shared/api/client';
import type { ConsumoReal } from '../../shared/api/types';

// ─────────────────────────────────────────────────────────────────────────────
// Consumo REAL: lo abastecido a cada área menos lo que el conteo del domingo devolvió
// (ajuste positivo de FABRICA), repartido en proporción a lo abastecido. El faltante del
// conteo (ajuste negativo) va en su columna: no se suma al consumo. Decisiones de J;
// la cuenta está en backend domain/consumo-real.ts.
// ─────────────────────────────────────────────────────────────────────────────

const nf = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 1 });
const ars0 = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 });
const inputCls =
  'rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-sky-500 focus:ring-1 focus:ring-sky-500';

// Default: las 8 semanas completas anteriores a la actual (la semana en curso todavía no
// tiene su conteo del domingo). El backend lleva el rango a lunes→domingo.
const ymd = (offset: number) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return d.toISOString().slice(0, 10);
};

export function ConsumoRealPanel() {
  const [desde, setDesde] = useState(ymd(-62));
  const [hasta, setHasta] = useState(ymd(-7));
  const [texto, setTexto] = useState('');
  const [area, setArea] = useState('');
  const [soloCorregidos, setSoloCorregidos] = useState(false);

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['consumos-real', desde, hasta],
    queryFn: () => apiGet<ConsumoReal>(`/api/consumos/real?desde=${desde}&hasta=${hasta}`),
  });

  const areaOpts = useMemo(() => {
    const m = new Map<number, string>();
    for (const i of data?.items ?? []) m.set(i.area_dep_3c, i.area_nombre ?? `Depósito ${i.area_dep_3c}`);
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [data]);

  const q = texto.trim().toLowerCase();
  const items = useMemo(() => {
    const ok = (nombre: string | null, codigo: string) =>
      !q || (nombre ?? '').toLowerCase().includes(q) || codigo.toLowerCase().includes(q);
    return (data?.items ?? []).filter(
      (i) =>
        (!area || String(i.area_dep_3c) === area) &&
        (!soloCorregidos || i.devuelto > 0 || i.faltante > 0) &&
        ok(i.producto_nombre, i.producto_3c),
    );
  }, [data, area, soloCorregidos, q]);
  const sinRepartir = (data?.sin_repartir ?? []).filter(
    (s) => !q || (s.producto_nombre ?? '').toLowerCase().includes(q) || s.producto_3c.toLowerCase().includes(q),
  );
  const costo = items.reduce((a, i) => a + (i.costo ?? 0), 0);

  return (
    <section className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold">Consumo real por área</h2>
          <p className="text-sm text-slate-500">
            {data
              ? `${data.desde} → ${data.hasta} (${data.semanas} sem, lunes a domingo) · costo consumido ${ars0.format(costo)}`
              : 'Cargando…'}
          </p>
          <p className="mt-1 max-w-3xl text-xs text-slate-500">
            Abastecido menos lo que devolvió el conteo del domingo (ajuste positivo de FABRICA), repartido entre las
            áreas según lo que se le abasteció a cada una esa semana. El faltante del conteo va aparte y no se suma.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input type="search" className={inputCls} placeholder="Buscar producto…" value={texto} onChange={(e) => setTexto(e.target.value)} />
          <select className={inputCls} value={area} onChange={(e) => setArea(e.target.value)}>
            <option value="">Todas las áreas</option>
            {areaOpts.map(([id, nombre]) => (
              <option key={id} value={id}>
                {nombre}
              </option>
            ))}
          </select>
          <label className="flex items-center gap-1 text-sm text-slate-500">
            <input type="checkbox" checked={soloCorregidos} onChange={(e) => setSoloCorregidos(e.target.checked)} />
            Solo con ajuste
          </label>
          <label className="flex items-center gap-1 text-sm text-slate-500">
            Desde
            <input type="date" className={inputCls} value={desde} onChange={(e) => setDesde(e.target.value)} />
          </label>
          <label className="flex items-center gap-1 text-sm text-slate-500">
            Hasta
            <input type="date" className={inputCls} value={hasta} onChange={(e) => setHasta(e.target.value)} />
          </label>
        </div>
      </div>

      {isError && <p className="rounded-lg bg-rose-50 px-4 py-3 text-sm text-rose-700">Error: {(error as Error).message}</p>}
      {isLoading && <p className="text-slate-500">Cargando consumo real…</p>}

      {data && (
        <>
          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500">
                  <th className="px-4 py-3 font-medium">Producto</th>
                  <th className="px-4 py-3 font-medium">Área</th>
                  <th className="px-4 py-3 text-right font-medium">Abastecido</th>
                  <th className="px-4 py-3 text-right font-medium" title="Parte del ajuste positivo del conteo que le toca al área">
                    Devuelto por conteo
                  </th>
                  <th className="px-4 py-3 text-right font-medium">Consumo real</th>
                  <th className="px-4 py-3 text-right font-medium">Prom. semanal</th>
                  <th className="px-4 py-3 text-right font-medium" title="Ajuste negativo del conteo, repartido. No se suma al consumo.">
                    Faltante conteo
                  </th>
                  <th className="px-4 py-3 font-medium">Unidad</th>
                  <th className="px-4 py-3 text-right font-medium">Costo</th>
                </tr>
              </thead>
              <tbody>
                {items.length === 0 && (
                  <tr>
                    <td colSpan={9} className="px-4 py-6 text-slate-500">
                      Sin consumos para este filtro.
                    </td>
                  </tr>
                )}
                {items.map((i) => (
                  <tr key={`${i.producto_3c}-${i.area_dep_3c}`} className="border-b border-slate-100 last:border-0">
                    <td className="px-4 py-2 text-slate-700">
                      <span className="mr-1.5 font-mono text-xs text-slate-400">{i.producto_3c}</span>
                      {i.producto_nombre ?? '(sin alta)'}
                    </td>
                    <td className="px-4 py-2 text-slate-600">{i.area_nombre ?? i.area_dep_3c}</td>
                    <td className="px-4 py-2 text-right tabular-nums text-slate-500">{nf.format(i.abastecido)}</td>
                    <td className="px-4 py-2 text-right tabular-nums text-amber-700">{i.devuelto > 0 ? `−${nf.format(i.devuelto)}` : ''}</td>
                    <td className="px-4 py-2 text-right font-medium tabular-nums text-slate-900">{nf.format(i.consumo_real)}</td>
                    <td className="px-4 py-2 text-right tabular-nums text-slate-700">{nf.format(i.promedio_semanal)}</td>
                    <td className="px-4 py-2 text-right tabular-nums text-rose-700">{i.faltante > 0 ? nf.format(i.faltante) : ''}</td>
                    <td className="px-4 py-2 text-slate-500">{i.unidad_base}</td>
                    <td className="px-4 py-2 text-right tabular-nums text-slate-700">
                      {i.costo == null ? <span className="text-slate-400">s/precio</span> : ars0.format(i.costo)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {sinRepartir.length > 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50/40 p-4 shadow-sm">
              <h3 className="text-sm font-semibold text-slate-700">Ajustes del conteo que no se pudieron repartir</h3>
              <p className="mb-3 text-xs text-slate-500">
                El conteo devolvió más de lo que se abasteció en la semana, o ajustó un producto que esa semana no salió a
                ninguna área. No es consumo: suele ser una recepción o un conteo anterior mal cargado. Conviene mirarlo en 3c.
              </p>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-amber-200 text-left text-xs uppercase tracking-wide text-slate-500">
                    <th className="py-2 font-medium">Producto</th>
                    <th className="py-2 text-right font-medium">De más (sin repartir)</th>
                    <th className="py-2 text-right font-medium">Faltante (sin área)</th>
                    <th className="py-2 font-medium">Unidad</th>
                  </tr>
                </thead>
                <tbody>
                  {sinRepartir.map((s) => (
                    <tr key={s.producto_3c} className="border-b border-amber-100 last:border-0">
                      <td className="py-1.5 text-slate-700">
                        <span className="mr-1.5 font-mono text-xs text-slate-400">{s.producto_3c}</span>
                        {s.producto_nombre ?? '(sin alta)'}
                      </td>
                      <td className="py-1.5 text-right tabular-nums">{s.positivo > 0 ? nf.format(s.positivo) : ''}</td>
                      <td className="py-1.5 text-right tabular-nums">{s.negativo > 0 ? nf.format(s.negativo) : ''}</td>
                      <td className="py-1.5 text-slate-500">{s.unidad_base}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}
