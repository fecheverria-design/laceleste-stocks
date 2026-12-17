import { Router } from 'express';
import { getAlertas, getConsumoReal, putRevisionAlerta } from '../controllers/consumo-real.controller.js';
import { getConsumos } from '../controllers/consumos.controller.js';
import { requireAuth } from '../middleware/auth.js';

export const consumosRouter = Router();

// Consumo por área (lo que sale de FABRICA a las áreas) + promedio semanal. Requiere login.
consumosRouter.get('/consumos', requireAuth, getConsumos);
// Consumo real: corregido por el ajuste positivo del conteo del domingo (repartido).
consumosRouter.get('/consumos/real', requireAuth, getConsumoReal);
// Abastecimientos atípicos (> 3× la mediana de 8 semanas) y su check "revisado".
consumosRouter.get('/consumos/alertas', requireAuth, getAlertas);
consumosRouter.put('/consumos/alertas/revision', requireAuth, putRevisionAlerta);
