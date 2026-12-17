import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiGet } from '../../shared/api/client';
import type { ConsumoReal } from '../../shared/api/types';
import { BarraFiltros, Campo, type ChipFiltro } from '../../shared/components/filtros';
import { IconoLupa } from '../../shared/components/iconos';
import { CLS_INPUT } from '../../shared/components/tabla';

// ─────────────────────────────────────────────────────────────────────────────
// Consumo REAL (reglas de J, 17/12):
//   · POR PRODUCTO: abastecido (salidas − devoluciones de las áreas) menos lo que el CONTEO
//     DEL DOMINGO DEL DEPÓSITO encontró de más. El faltante del conteo va aparte, no suma.
//   · POR ÁREA: lo que recibió cada área neto de lo que devolvió. Sin corrección: el conteo es
//     del depósito y no dice a qué área corresponde.
// El período es de semanas enteras y se MUESTRA cuál se toma (con año): con fechas sueltas
// sin aviso, un domingo→sábado tocaba dos semanas y sumaba las dos. La cuenta está en
// backend domain/consumo-real.ts.
// ─────────────────────────────────────────────────────────────────────────────

const nf = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 1 });
const ars0 = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 });

// ── Semanas ─────────────────────────────────────────────────────────────────
// El período SIEMPRE es de semanas enteras (lunes→domingo), porque el conteo del depósito es
// semanal. Se puede elegir cualquier día con el calendario, pero al lado se muestra la semana
// completa que se toma, con el año: nada se estira sin que se vea.
const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const fecha = (s: string) => `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`;
const deIso = (s: string) => new Date(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));
const mas = (s: string, dias: number) => {
  const d = deIso(s);
  d.setDate(d.getDate() + dias);
  return iso(d);
};
const lunesDe = (s: string) => mas(s, -((deIso(s).getDay() + 6) % 7));
const domingoDe = (s: string) => mas(lunesDe(s), 6);

const HOY = iso(new Date());
const LUNES_ACTUAL = lunesDe(HOY);
// Atajos: semanas COMPLETAS anteriores a la actual (la en curso no tiene su conteo todavía).
const ATAJOS = [1, 4, 8, 12].map((n) => ({
  n,
  label: n === 1 ? 'Última semana' : `Últimas ${n}`,
  desde: mas(LUNES_ACTUAL, -7 * n),
  hasta: mas(LUNES_ACTUAL, -1),
}));
const DEFAULT = ATAJOS.find((a) => a.n === 8)!;

type Vista = 'producto' | 'area';

export function ConsumoRealPanel() {
  const [desde, setDesde] = useState(DEFAULT.desde); // siempre un lunes
  const [hasta, setHasta] = useState(DEFAULT.hasta); // siempre un domingo
  const [vista, setVista] = useState<Vista>('producto');
  const [texto, setTexto] = useState('');
  const [area, setArea] = useState('');
  const [soloConteo, setSoloConteo] = useState(false);
  const [abierto, setAbierto] = useState(false);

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
  const semanas = Math.round((deIso(hasta).getTime() - deIso(desde).getTime()) / 86_400_000 + 1) / 7;
  const atajo = ATAJOS.find((a) => a.desde === desde && a.hasta === hasta);
  const incluyeEnCurso = hasta >= LUNES_ACTUAL;

  // Elegir un día cualquiera → se toma su semana entera. Si las puntas se cruzan, se acomodan.
  const elegirDesde = (dia: string) => {
    if (!dia) return;
    const l = lunesDe(dia > HOY ? HOY : dia);
    setDesde(l);
    if (l > hasta) setHasta(domingoDe(l));
  };
  const elegirHasta = (dia: string) => {
    if (!dia) return;
    const d = domingoDe(dia > HOY ? HOY : dia);
    setHasta(d);
    if (d < desde) setDesde(lunesDe(d));
  };

  const chips: ChipFiltro[] = [];
  if (vista === 'area' && area) {
    const nombre = areaOpts.find(([id]) => String(id) === area)?.[1] ?? area;
    chips.push({ key: 'area', label: `Área: ${nombre}`, onQuitar: () => setArea('') });
  }
  if (vista === 'producto' && soloConteo) chips.push({ key: 'conteo', label: 'Solo con conteo', onQuitar: () => setSoloConteo(false) });
  if (q) chips.push({ key: 'texto', label: `Buscar: ${texto.trim()}`, onQuitar: () => setTexto('') });

  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-xl font-semibold">Consumo real</h2>
        <p className="text-sm text-slate-500">
          Semanas del <strong className="font-medium text-slate-700">lunes {fecha(desde)}</strong> al{' '}
          <strong className="font-medium text-slate-700">domingo {fecha(hasta)}</strong> ({semanas} sem)
          {data && ` · costo ${ars0.format(costo)}`}
        </p>
        <p className="mt-1 max-w-3xl text-xs text-slate-500">
          {vista === 'producto'
            ? 'Por producto: lo que salió a las áreas, menos lo que devolvieron, menos lo que el conteo del domingo del depósito encontró de más. El faltante del conteo va aparte y no se suma.'
            : 'Por área: lo que recibió cada área menos lo que devolvió. Sin la corrección del conteo, que es del depósito y no dice a qué área corresponde.'}
        </p>
        {incluyeEnCurso && (
          <p className="mt-1 text-xs text-amber-700">Incluye la semana en curso, que todavía no tiene su conteo del domingo.</p>
        )}
      </div>

      <BarraFiltros
        abierto={abierto}
        onToggle={() => setAbierto((v) => !v)}
        chips={chips}
        onLimpiar={() => {
          setArea('');
          setSoloConteo(false);
          setTexto('');
        }}
        principal={
          <>
            <div className="inline-flex rounded-lg border border-slate-300 bg-white p-0.5">
              {(['producto', 'area'] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setVista(v)}
                  className={`rounded-md px-3 py-1.5 text-sm font-medium transition ${
                    vista === v ? 'bg-sky-600 text-white' : 'text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  {v === 'producto' ? 'Por producto' : 'Por área'}
                </button>
              ))}
            </div>
            <div className="inline-flex rounded-lg border border-slate-300 bg-white p-0.5">
              {ATAJOS.map((a) => (
                <button
                  key={a.n}
                  type="button"
                  onClick={() => {
                    setDesde(a.desde);
                    setHasta(a.hasta);
                  }}
                  title={`Lunes ${fecha(a.desde)} al domingo ${fecha(a.hasta)}`}
                  className={`rounded-md px-3 py-1.5 text-sm font-medium transition ${
                    atajo?.n === a.n ? 'bg-sky-600 text-white' : 'text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  {a.label}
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
                placeholder="Buscar producto…"
                className={`${CLS_INPUT} w-56 pl-9`}
              />
            </div>
          </>
        }
        avanzados={
          <>
            <Campo label={`Desde (se toma desde el lunes ${fecha(desde)})`}>
              <input type="date" value={desde} max={HOY} onChange={(e) => elegirDesde(e.target.value)} className={CLS_INPUT} />
            </Campo>
            <Campo label={`Hasta (se toma hasta el domingo ${fecha(hasta)})`}>
              <input type="date" value={hasta} max={domingoDe(HOY)} onChange={(e) => elegirHasta(e.target.value)} className={CLS_INPUT} />
            </Campo>
            {vista === 'area' ? (
              <Campo label="Área">
                <select value={area} onChange={(e) => setArea(e.target.value)} className={CLS_INPUT}>
                  <option value="">Todas</option>
                  {areaOpts.map(([id, nombre]) => (
                    <option key={id} value={id}>
                      {nombre}
                    </option>
                  ))}
                </select>
              </Campo>
            ) : (
              <Campo label="Conteo del domingo">
                <label className="flex h-[38px] items-center gap-2 text-sm text-slate-600">
                  <input type="checkbox" checked={soloConteo} onChange={(e) => setSoloConteo(e.target.checked)} />
                  Solo productos con conteo
                </label>
              </Campo>
            )}
          </>
        }
      />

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
