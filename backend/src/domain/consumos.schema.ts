import { z } from 'zod';

// Filtros del reporte de consumos (regla #8: compartido con el front).
const fechaYmd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Formato esperado YYYY-MM-DD');

export const ConsumosQuerySchema = z
  .object({
    desde: fechaYmd.optional(), // default: hace 12 semanas
    hasta: fechaYmd.optional(), // default: hoy
    producto_3c: z.string().trim().min(1).max(32).optional(),
  })
  .refine((q) => !q.desde || !q.hasta || q.desde <= q.hasta, {
    message: 'desde no puede ser posterior a hasta',
    path: ['desde'],
  });

export type ConsumosQuery = z.infer<typeof ConsumosQuerySchema>;

// Consumo real y alertas: mismo filtro de período. El service lo lleva a semanas enteras
// (lunes→domingo) para el consumo real; las alertas usan el rango tal cual.
export const ConsumoRealQuerySchema = z
  .object({
    desde: fechaYmd.optional(), // default: 8 semanas completas hacia atrás
    hasta: fechaYmd.optional(),
  })
  .refine((q) => !q.desde || !q.hasta || q.desde <= q.hasta, {
    message: 'desde no puede ser posterior a hasta',
    path: ['desde'],
  });

// El check "revisado" de una alerta. `revisado: false` lo saca.
export const AlertaRevisionSchema = z.object({
  fecha: fechaYmd,
  area_dep_3c: z.coerce.number().int().positive(),
  producto_3c: z.string().trim().min(1).max(32),
  revisado: z.boolean(),
  nota: z.string().trim().max(500).nullable().optional(),
});

export type ConsumoRealQuery = z.infer<typeof ConsumoRealQuerySchema>;
export type AlertaRevisionPayload = z.infer<typeof AlertaRevisionSchema>;
