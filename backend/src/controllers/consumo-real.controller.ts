import type { Request, Response } from 'express';
import { z } from 'zod';
import { badRequest } from '../domain/errors.js';
import { AlertaRevisionSchema, ConsumoRealQuerySchema } from '../domain/consumos.schema.js';
import { borrarRevisionAlerta, guardarRevisionAlerta } from '../repositories/consumos.repository.js';
import { obtenerAlertas, obtenerConsumoReal } from '../services/consumo-real.service.js';

// Fecha local YYYY-MM-DD con offset de días.
function ymd(offsetDias = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDias);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

// GET /api/consumos/real — consumo corregido por el conteo, por (producto, área).
// Default: las 8 semanas completas anteriores a la actual (la semana en curso todavía no
// tiene su conteo del domingo).
export async function getConsumoReal(req: Request, res: Response): Promise<void> {
  const parsed = ConsumoRealQuerySchema.safeParse(req.query);
  if (!parsed.success) throw badRequest('VALIDACION', z.prettifyError(parsed.error));
  const desde = parsed.data.desde ?? ymd(-7 * 8 - 6);
  const hasta = parsed.data.hasta ?? ymd(-7);
  res.status(200).json(await obtenerConsumoReal({ desde, hasta }));
}

// GET /api/consumos/alertas — abastecimientos atípicos. Default: últimos 14 días.
export async function getAlertas(req: Request, res: Response): Promise<void> {
  const parsed = ConsumoRealQuerySchema.safeParse(req.query);
  if (!parsed.success) throw badRequest('VALIDACION', z.prettifyError(parsed.error));
  const desde = parsed.data.desde ?? ymd(-13);
  const hasta = parsed.data.hasta ?? ymd(0);
  res.status(200).json(await obtenerAlertas({ desde, hasta }));
}

// PUT /api/consumos/alertas/revision — el check "revisado". `revisado: false` lo saca.
export async function putRevisionAlerta(req: Request, res: Response): Promise<void> {
  const parsed = AlertaRevisionSchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('VALIDACION', z.prettifyError(parsed.error));
  const { fecha, area_dep_3c, producto_3c, revisado, nota } = parsed.data;
  if (!revisado) {
    await borrarRevisionAlerta({ fecha, areaDep3c: area_dep_3c, producto3c: producto_3c });
    res.status(200).json({ ok: true, revision: null });
    return;
  }
  await guardarRevisionAlerta({
    fecha,
    areaDep3c: area_dep_3c,
    producto3c: producto_3c,
    nota: nota ?? null,
    // Regla #7: la revisión queda a nombre de quien la hizo.
    usuarioId: req.user!.id,
  });
  res.status(200).json({ ok: true });
}
