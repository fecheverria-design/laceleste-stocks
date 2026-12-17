import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiPut } from '../../shared/api/client';
import type { AlertaItem, Alertas } from '../../shared/api/types';
import { BarraFiltros, Campo, type ChipFiltro } from '../../shared/components/filtros';
import { IconoLupa } from '../../shared/components/iconos';
import { CLS_INPUT } from '../../shared/components/tabla';

// ─────────────────────────────────────────────────────────────────────────────
// Abastecimientos atípicos: lo que salió de FABRICA a un área de un producto en un día,
// cuando supera 3× la mediana de ese producto→área en las 8 semanas anteriores (decisión de
// J). Sale de los RINT que entran cada hora desde la app del compañero, así que se ve en el
// día. La lista se revisa de a una con un check que queda con nombre y fecha.
// ─────────────────────────────────────────────────────────────────────────────

const nf = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 1 });
const ars0 = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 });

const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const ymd = (offset: number) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return iso(d);
};
const ddmm = (f: string) => `${f.slice(8, 10)}/${f.slice(5, 7)}`;
const fecha = (f: string) => `${f.slice(8, 10)}/${f.slice(5, 7)}/${f.slice(0, 4)}`;
const HOY = ymd(0);
const ATAJOS = [7, 14, 30].map((dias) => ({ dias, label: `Últimos ${dias} días`, desde: ymd(-(dias - 1)), hasta: HOY }));

type Orden = 'valor' | 'fecha' | 'veces';

export function AlertasPanel() {
  const qc = useQueryClient();
  const [desde, setDesde] = useState(ymd(-13));
  const [hasta, setHasta] = useState(ymd(0));
  const [texto, setTexto] = useState('');
  const [verRevisadas, setVerRevisadas] = useState(false);
  const [orden, setOrden] = useState<Orden>('valor');
  const [abierto, setAbierto] = useState(false);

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

  const chips: ChipFiltro[] = [];
  if (q) chips.push({ key: 'texto', label: `Buscar: ${texto.trim()}`, onQuitar: () => setTexto('') });
  if (verRevisadas) chips.push({ key: 'rev', label: 'Incluye revisadas', onQuitar: () => setVerRevisadas(false) });
  const atajo = ATAJOS.find((x) => x.desde === desde && x.hasta === hasta);

  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-xl font-semibold">Abastecimientos atípicos</h2>
        <p className="text-sm text-slate-500">
          Del <strong className="font-medium text-slate-700">{fecha(desde)}</strong> al{' '}
          <strong className="font-medium text-slate-700">{fecha(hasta)}</strong>
          {data && ` · ${data.items.length} alerta(s) · ${data.pendientes} sin revisar`}
        </p>
        {data && (
          <p className="mt-1 max-w-3xl text-xs text-slate-500">
            Un día en que a un área se le abasteció más de {data.regla.factor}× lo normal de ese producto (la mediana de
            las {data.regla.ventana_dias / 7} semanas anteriores; hacen falta al menos {data.regla.min_muestras} días
            previos para juzgar).
          </p>
        )}
      </div>

      <BarraFiltros
        abierto={abierto}
        onToggle={() => setAbierto((v) => !v)}
        chips={chips}
        onLimpiar={() => {
          setTexto('');
          setVerRevisadas(false);
        }}
        principal={
          <>
            <div className="inline-flex rounded-lg border border-slate-300 bg-white p-0.5">
              {ATAJOS.map((x) => (
                <button
                  key={x.dias}
                  type="button"
                  onClick={() => {
                    setDesde(x.desde);
                    setHasta(x.hasta);
                  }}
                  title={`${fecha(x.desde)} al ${fecha(x.hasta)}`}
                  className={`rounded-md px-3 py-1.5 text-sm font-medium transition ${
                    atajo?.dias === x.dias ? 'bg-sky-600 text-white' : 'text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  {x.label}
                </button>
              ))}
            </div>
            <div className="relative">
              <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400">
                <IconoLupa />
              </span>
              <input
                value={texto}
                onChange={(e) => setTexto(e.target.value)}
                placeholder="Buscar producto o área…"
                className={`${CLS_INPUT} w-56 pl-9`}
              />
            </div>
            <select className={CLS_INPUT} value={orden} onChange={(e) => setOrden(e.target.value as Orden)}>
              <option value="valor">Más caro primero</option>
              <option value="fecha">Más reciente primero</option>
              <option value="veces">Más veces lo normal</option>
            </select>
          </>
        }
        avanzados={
          <>
            <Campo label="Desde">
              <input
                type="date"
                value={desde}
                max={hasta}
                onChange={(e) => e.target.value && setDesde(e.target.value)}
                className={CLS_INPUT}
              />
            </Campo>
            <Campo label="Hasta">
              <input
                type="date"
                value={hasta}
                min={desde}
                max={HOY}
                onChange={(e) => e.target.value && setHasta(e.target.value)}
                className={CLS_INPUT}
              />
            </Campo>
            <Campo label="Revisadas">
              <label className="flex h-[38px] items-center gap-2 text-sm text-slate-600">
                <input type="checkbox" checked={verRevisadas} onChange={(e) => setVerRevisadas(e.target.checked)} />
                Mostrar también las revisadas
              </label>
            </Campo>
          </>
        }
      />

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
