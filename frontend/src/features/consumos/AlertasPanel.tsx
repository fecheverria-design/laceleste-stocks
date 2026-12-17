import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiPut } from '../../shared/api/client';
import type { AlertaItem, Alertas } from '../../shared/api/types';

// ─────────────────────────────────────────────────────────────────────────────
// Abastecimientos atípicos: lo que salió de FABRICA a un área de un producto en un día,
// cuando supera 3× la mediana de ese producto→área en las 8 semanas anteriores (decisión de
// J). Sale de los RINT que entran cada hora desde la app del compañero, así que se ve en el
// día. La lista se revisa de a una con un check que queda con nombre y fecha.
// ─────────────────────────────────────────────────────────────────────────────

const nf = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 1 });
const ars0 = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 });
const inputCls =
  'rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-sky-500 focus:ring-1 focus:ring-sky-500';

const ymd = (offset: number) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return d.toISOString().slice(0, 10);
};
const ddmm = (f: string) => `${f.slice(8, 10)}/${f.slice(5, 7)}`;

type Orden = 'valor' | 'fecha' | 'veces';

export function AlertasPanel() {
  const qc = useQueryClient();
  const [desde, setDesde] = useState(ymd(-13));
  const [hasta, setHasta] = useState(ymd(0));
  const [texto, setTexto] = useState('');
  const [verRevisadas, setVerRevisadas] = useState(false);
  const [orden, setOrden] = useState<Orden>('valor');

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['consumos-alertas', desde, hasta],
    queryFn: () => apiGet<Alertas>(`/api/consumos/alertas?desde=${desde}&hasta=${hasta}`),
  });

  const revisar = useMutation({
    mutationFn: (v: { a: AlertaItem; revisado: boolean; nota?: string | null }) =>
      apiPut('/api/consumos/alertas/revision', {
        fecha: v.a.fecha,
        area_dep_3c: v.a.area_dep_3c,
        producto_3c: v.a.producto_3c,
        revisado: v.revisado,
        nota: v.nota ?? v.a.revision?.nota ?? null,
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['consumos-alertas'] });
    },
  });

  const q = texto.trim().toLowerCase();
  const items = useMemo(() => {
    const lista = (data?.items ?? []).filter(
      (a) =>
        (verRevisadas || !a.revision) &&
        (!q ||
          (a.producto_nombre ?? '').toLowerCase().includes(q) ||
          a.producto_3c.includes(q) ||
          (a.area_nombre ?? '').toLowerCase().includes(q)),
    );
    const cmp: Record<Orden, (x: AlertaItem, y: AlertaItem) => number> = {
      valor: (x, y) => (y.exceso_valor ?? -1) - (x.exceso_valor ?? -1),
      fecha: (x, y) => y.fecha.localeCompare(x.fecha) || y.veces - x.veces,
      veces: (x, y) => y.veces - x.veces,
    };
    return [...lista].sort(cmp[orden]);
  }, [data, q, verRevisadas, orden]);

  const pedirNota = (a: AlertaItem) => {
    const nota = window.prompt('Nota (opcional): por qué está bien o qué pasó', a.revision?.nota ?? '');
    if (nota === null) return;
    revisar.mutate({ a, revisado: true, nota: nota.trim() || null });
  };

  return (
    <section className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold">Abastecimientos atípicos</h2>
          <p className="text-sm text-slate-500">
            {data
              ? `${data.desde} → ${data.hasta} · ${data.items.length} alerta(s) · ${data.pendientes} sin revisar`
              : 'Cargando…'}
          </p>
          {data && (
            <p className="mt-1 max-w-3xl text-xs text-slate-500">
              Un día en que a un área se le abasteció más de {data.regla.factor}× lo normal de ese producto (la mediana de
              las {data.regla.ventana_dias / 7} semanas anteriores; hacen falta al menos {data.regla.min_muestras} días
              previos para juzgar). Ordenada por cuánto vale lo que se fue de más.
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input type="search" className={inputCls} placeholder="Buscar producto o área…" value={texto} onChange={(e) => setTexto(e.target.value)} />
          <select className={inputCls} value={orden} onChange={(e) => setOrden(e.target.value as Orden)}>
            <option value="valor">Más caro primero</option>
            <option value="fecha">Más reciente primero</option>
            <option value="veces">Más veces la mediana</option>
          </select>
          <label className="flex items-center gap-1 text-sm text-slate-500">
            <input type="checkbox" checked={verRevisadas} onChange={(e) => setVerRevisadas(e.target.checked)} />
            Ver revisadas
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
      {isLoading && <p className="text-slate-500">Buscando abastecimientos atípicos…</p>}

      {data && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500">
                <th className="px-4 py-3 font-medium">Día</th>
                <th className="px-4 py-3 font-medium">Producto</th>
                <th className="px-4 py-3 font-medium">Área</th>
                <th className="px-4 py-3 text-right font-medium">Abastecido</th>
                <th className="px-4 py-3 text-right font-medium">Lo normal</th>
                <th className="px-4 py-3 text-right font-medium">Veces</th>
                <th className="px-4 py-3 text-right font-medium" title="(abastecido − lo normal) × precio vigente">
                  De más ($)
                </th>
                <th className="px-4 py-3 font-medium">Revisado</th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-4 py-6 text-slate-500">
                    {data.items.length === 0 ? 'Ningún abastecimiento atípico en el período.' : 'Nada pendiente para este filtro.'}
                  </td>
                </tr>
              )}
              {items.map((a) => (
                <tr key={`${a.fecha}-${a.area_dep_3c}-${a.producto_3c}`} className="border-b border-slate-100 align-top last:border-0">
                  <td className="px-4 py-2 tabular-nums text-slate-600">{ddmm(a.fecha)}</td>
                  <td className="px-4 py-2 text-slate-700">
                    <span className="mr-1.5 font-mono text-xs text-slate-400">{a.producto_3c}</span>
                    {a.producto_nombre ?? '(sin alta)'}
                  </td>
                  <td className="px-4 py-2 text-slate-600">{a.area_nombre ?? a.area_dep_3c}</td>
                  <td className="px-4 py-2 text-right font-medium tabular-nums text-slate-900">
                    {nf.format(a.cantidad)} <span className="text-xs font-normal text-slate-400">{a.unidad_base}</span>
                  </td>
                  <td className="px-4 py-2 text-right tabular-nums text-slate-500">{nf.format(a.mediana)}</td>
                  <td className="px-4 py-2 text-right tabular-nums font-semibold text-amber-700">{nf.format(a.veces)}×</td>
                  <td className="px-4 py-2 text-right tabular-nums text-slate-700">
                    {a.exceso_valor == null ? <span className="text-slate-400">s/precio</span> : ars0.format(a.exceso_valor)}
                  </td>
                  <td className="px-4 py-2">
                    {a.revision ? (
                      <div className="text-xs text-slate-500">
                        <label className="flex items-center gap-1.5 text-emerald-700">
                          <input
                            type="checkbox"
                            checked
                            disabled={revisar.isPending}
                            onChange={() => revisar.mutate({ a, revisado: false })}
                          />
                          {a.revision.revisado_por ?? 'Revisado'} · {a.revision.revisado_en}
                        </label>
                        {a.revision.nota && <p className="mt-0.5 italic">“{a.revision.nota}”</p>}
                      </div>
                    ) : (
                      <label className="flex items-center gap-1.5 text-xs text-slate-500">
                        <input type="checkbox" checked={false} disabled={revisar.isPending} onChange={() => pedirNota(a)} />
                        Marcar
                      </label>
                    )}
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
