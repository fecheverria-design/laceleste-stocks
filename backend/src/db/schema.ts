import {
  bigint,
  bigserial,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  serial,
  smallint,
  text,
  time,
  timestamp,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

// ─────────────────────────────────────────────────────────────────────────────
// Schema de referencia: §8 de docs/ARCHITECTURE.md.
// Se mantienen nombres y tipos EXACTOS del DDL. Tipos de movimiento como catálogo
// (no enum). La matview stock_actual, las secuencias de correlativos y la función
// generar_nro viven en una migración SQL custom (no se modelan en Drizzle).
// ─────────────────────────────────────────────────────────────────────────────

// Concepto genérico: DEPOSITO | AREA | SUCURSAL. Multi-depósito sale gratis.
export const ubicaciones = pgTable('ubicaciones', {
  id: serial('id').primaryKey(),
  nombre: varchar('nombre', { length: 100 }).notNull(),
  tipo: varchar('tipo', { length: 16 }).notNull(), // 'DEPOSITO' | 'AREA' | 'SUCURSAL'
  depId3c: integer('dep_id_3c').notNull().unique(), // EL PUENTE CON 3C (una ubicación por dep de 3c)
  // Solo las ubicaciones con lleva_stock=true acumulan stock. El resto (áreas de
  // producción, proveedores, ajustes, devolución) son tránsito/virtuales. El stock
  // se calcula por doble entrada: +cantidad al destino y −cantidad al origen, pero
  // solo si ese lado lleva_stock. Define quién lleva stock con `npm run db:stock-en`.
  llevaStock: boolean('lleva_stock').notNull().default(false),
  activo: boolean('activo').notNull().default(true),
});

// Catálogo extensible. Sumar DEVOLUCION/TRANSFERENCIA = insertar fila, cero migración.
export const tiposMovimiento = pgTable('tipos_movimiento', {
  id: serial('id').primaryKey(),
  codigo: varchar('codigo', { length: 16 }).notNull().unique(), // 'RECEPCION' | 'RINT' | 'AJUSTE' | (futuros)
  nombre: varchar('nombre', { length: 100 }).notNull(),
  signoStock: smallint('signo_stock').notNull(), // +1 suma, -1 resta, 0 según renglón
});

// codigo_3c es la PK: viene del maestro de 3c, NO se inventa.
export const productos = pgTable('productos', {
  codigo3c: varchar('codigo_3c', { length: 32 }).primaryKey(),
  nombre: varchar('nombre', { length: 200 }).notNull(),
  unidadBase: varchar('unidad_base', { length: 16 }).notNull(), // 'KG' | 'UN' | 'LT'
  familia: varchar('familia', { length: 64 }), // nullable; viene de 3c (PACKAGING, MATERIAS PRIMAS…)
  subfamilia: varchar('subfamilia', { length: 64 }), // nullable; subrubro de 3c (sub-agrupa el conteo)
  // Presentación / unidad mínima de compra (texto descriptivo del bulto: "1 Caja = 36 ud.").
  presentacionCompra: varchar('presentacion_compra', { length: 100 }),
  // Factor: cuántas UNIDADES BASE trae un bulto (36, 80, 300…). 1 = se cuenta suelto.
  // Habilita contar en bultos en el inventario: base = bultos * unidades_por_bulto.
  unidadesPorBulto: numeric('unidades_por_bulto', { precision: 12, scale: 3 }),
  clasificacionAbc: varchar('clasificacion_abc', { length: 4 }), // A | B | C (importancia)
  informacion: text('informacion'), // notas libres (ej. medidas)
  presentacion: jsonb('presentacion'), // {"bulto":"bolsa","equivale":25,"unidad":"KG"} — puerta abierta (legacy)
  activo: boolean('activo').notNull().default(true),
  // true = artículo creado en NUESTRA app (no vino de 3c). Su codigo_3c es propio (continúa
  // la numeración) y NO es un ID oficial de 3c → trazabilidad para mapear/corregir si 3c
  // luego usa ese mismo número (matiz de la Regla #1, decisión de J).
  creadoLocal: boolean('creado_local').notNull().default(false),
});

export const usuarios = pgTable('usuarios', {
  id: serial('id').primaryKey(),
  nombre: varchar('nombre', { length: 100 }).notNull(),
  email: varchar('email', { length: 150 }).notNull().unique(),
  passHash: varchar('pass_hash', { length: 255 }).notNull(),
  rol: varchar('rol', { length: 16 }).notNull(), // 'ADMIN' | 'DEPOSITO' (v1)
  activo: boolean('activo').notNull().default(true),
});

// Puerta abierta — lógica de proveedor sin implementar en v1, pero el maestro se
// puede poblar (import desde 3c). numero_3c = ID del proveedor en 3c (regla #1),
// clave para deduplicar al importar y mapear a futuro.
export const proveedores = pgTable('proveedores', {
  id: serial('id').primaryKey(),
  numero3c: integer('numero_3c').unique(),
  nombre: varchar('nombre', { length: 150 }).notNull(),
  cuit: varchar('cuit', { length: 20 }),
});

export const lotes = pgTable('lotes', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  producto3c: varchar('producto_3c', { length: 32 })
    .notNull()
    .references(() => productos.codigo3c),
  codigoLote: varchar('codigo_lote', { length: 64 }),
  vencimiento: date('vencimiento'),
});

// Cabecera del movimiento.
export const movimientos = pgTable(
  'movimientos',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    nro: varchar('nro', { length: 32 }).notNull().unique(), // 'RINT-2026-00452' (propio)
    tipoId: integer('tipo_id')
      .notNull()
      .references(() => tiposMovimiento.id),
    fecha: date('fecha').notNull(),
    hora: time('hora').notNull(),
    turno: varchar('turno', { length: 16 }), // 'MAÑANA' | 'TARDE' | NULL
    origenId: integer('origen_id')
      .notNull()
      .references(() => ubicaciones.id),
    destinoId: integer('destino_id')
      .notNull()
      .references(() => ubicaciones.id),
    estado: varchar('estado', { length: 16 }).notNull().default('BORRADOR'), // 'BORRADOR'|'CONFIRMADO'|'ANULADO'
    proyeccion: varchar('proyeccion', { length: 16 }), // 'MIN'|'MED'|'MAX'|'ESP' (solo Rint)
    proveedorId: integer('proveedor_id').references(() => proveedores.id), // nullable, puerta abierta
    usuarioId: integer('usuario_id')
      .notNull()
      .references(() => usuarios.id),
    nro3c: varchar('nro_3c', { length: 64 }), // nullable, sync con 3c
    // Clave de idempotencia del POST M2M de abastecimientos: id externo que manda la app
    // del compañero. Nullable (los movimientos propios no la usan); unique → reenvío del
    // mismo abastecimiento no duplica.
    idempotenciaKey: varchar('idempotencia_key', { length: 100 }),
    observaciones: text('observaciones'),
    creadoEn: timestamp('creado_en', { withTimezone: true }).notNull().defaultNow(),
    confirmadoEn: timestamp('confirmado_en', { withTimezone: true }),
    anuladoEn: timestamp('anulado_en', { withTimezone: true }),
    anuladoPor: integer('anulado_por').references(() => usuarios.id),
  },
  (t) => [
    index('idx_mov_fecha').on(t.fecha.desc()),
    index('idx_mov_estado').on(t.estado),
    index('idx_mov_destino_fecha').on(t.destinoId, t.fecha.desc()),
    // Idempotencia M2M: una key se usa una sola vez (NULLs distintos → no afecta a los propios).
    uniqueIndex('uq_mov_idempotencia').on(t.idempotenciaKey),
  ],
);

// Renglones del movimiento. cantidad_real es LA VERDAD: mueve el stock, obligatoria.
export const movimientosDetalle = pgTable(
  'movimientos_detalle',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    movimientoId: bigint('movimiento_id', { mode: 'number' })
      .notNull()
      .references(() => movimientos.id, { onDelete: 'restrict' }),
    producto3c: varchar('producto_3c', { length: 32 })
      .notNull()
      .references(() => productos.codigo3c),
    cantidadReal: numeric('cantidad_real', { precision: 12, scale: 3 }).notNull(),
    cantidadSugerida: numeric('cantidad_sugerida', { precision: 12, scale: 3 }), // referencia, nullable (solo Rint)
    stockContado: numeric('stock_contado', { precision: 12, scale: 3 }), // nullable (solo Rint)
    unidad: varchar('unidad', { length: 16 }).notNull(),
    loteId: bigint('lote_id', { mode: 'number' }).references(() => lotes.id), // nullable, puerta abierta
    observaciones: text('observaciones'),
  },
  (t) => [
    index('idx_det_mov').on(t.movimientoId),
    index('idx_det_producto').on(t.producto3c),
    check('chk_real_positiva', sql`${t.cantidadReal} >= 0`),
  ],
);

// Historial de ediciones (regla #4 relajada 2026-06-19: el confirmado es editable,
// pero queda rastro). Una fila por edición; `cambios` lista qué campos cambiaron con
// su valor antes/después, para poder conciliar correcciones con 3c (regla #7).
export const movimientosAuditoria = pgTable(
  'movimientos_auditoria',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    movimientoId: bigint('movimiento_id', { mode: 'number' })
      .notNull()
      .references(() => movimientos.id),
    usuarioId: integer('usuario_id')
      .notNull()
      .references(() => usuarios.id),
    accion: varchar('accion', { length: 16 }).notNull(), // 'EDICION' (futuro: otras)
    cambios: jsonb('cambios').notNull(), // [{ campo, antes, despues }]
    creadoEn: timestamp('creado_en', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('idx_audit_mov').on(t.movimientoId)],
);

// Historial de precios por producto. Una fila = un precio de un proveedor en una fecha,
// con un TIPO: COMPRA (lo que efectivamente se pagó) o ACTUALIZACION (precio de lista
// del proveedor). proveedor_id nullable (carga manual).
// Cargar un precio = fila nueva; corregir = editar/borrar. Audita quién lo cargó (regla #7).
//
// Cuál de todas es "el precio del producto" lo decide `ordenPrecio()`
// (repositories/precio-vigente.ts), que es la ÚNICA definición de la prelación:
// el precio CONTROLADO a mano gana; si no hay, la última COMPRA; si nunca hubo compra,
// la última ACTUALIZACION como referencia.
export const precios = pgTable(
  'precios',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    producto3c: varchar('producto_3c', { length: 32 })
      .notNull()
      .references(() => productos.codigo3c),
    proveedorId: integer('proveedor_id').references(() => proveedores.id), // nullable
    precio: numeric('precio', { precision: 14, scale: 4 }).notNull(), // ARS, hasta 4 decimales
    tipo: varchar('tipo', { length: 16 }).notNull().default('COMPRA'), // 'COMPRA' | 'ACTUALIZACION'
    vigenteDesde: date('vigente_desde').notNull(), // fecha del precio (compra o actualización)
    // Marca manual de "este es EL precio de este producto" (decisión de J 2026-08-04: lo que
    // marca compras es la verdad absoluta, porque tanto una compra como una actualización
    // pueden ser un error de carga). Es independiente del `tipo`: una ACTUALIZACION marcada
    // sigue siendo una actualización, pero manda. Uno solo por producto (índice parcial).
    controladoEn: timestamp('controlado_en', { withTimezone: true }),
    controladoPor: integer('controlado_por').references(() => usuarios.id),
    usuarioId: integer('usuario_id')
      .notNull()
      .references(() => usuarios.id),
    creadoEn: timestamp('creado_en', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_precios_producto_fecha').on(t.producto3c, t.vigenteDesde.desc()),
    // Un registro por (producto, proveedor, fecha, tipo): permite compra y actualización
    // el mismo día y varios proveedores; hace idempotente la importación (upsert por esta clave).
    uniqueIndex('uq_precio_prod_prov_fecha_tipo').on(t.producto3c, t.proveedorId, t.vigenteDesde, t.tipo),
    // Un solo precio controlado por producto: marcar uno nuevo desmarca el anterior.
    uniqueIndex('uq_precio_controlado_producto')
      .on(t.producto3c)
      .where(sql`${t.controladoEn} IS NOT NULL`),
    check('chk_precio_positivo', sql`${t.precio} >= 0`),
  ],
);

// Compras reales a proveedores (una fila = un renglón de una factura/orden de 3c). Base
// del "gasto por proveedor". precio_total es el neto (sin IVA); total_con_iva es lo
// efectivamente pagado. Idempotente por (numero, producto_3c).
export const compras = pgTable(
  'compras',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    numero: varchar('numero', { length: 64 }).notNull(), // NUMERO del documento de 3c
    // Un remito puede repetir el MISMO producto en varias líneas (distinta cantidad o precio).
    // Como el export de 3c no trae id de línea, lo numera el importador por orden de aparición.
    // Sin esto la segunda línea pisaba a la primera: 65 renglones y $60,7M perdidos (ver 0016).
    renglon: integer('renglon').notNull().default(1),
    fecha: date('fecha').notNull(),
    producto3c: varchar('producto_3c', { length: 32 })
      .notNull()
      .references(() => productos.codigo3c),
    proveedorId: integer('proveedor_id').references(() => proveedores.id), // nullable si no resuelve
    cantidad: numeric('cantidad', { precision: 14, scale: 4 }).notNull(),
    precioUnitario: numeric('precio_unitario', { precision: 14, scale: 4 }).notNull(),
    precioTotal: numeric('precio_total', { precision: 16, scale: 2 }).notNull(), // neto (sin IVA)
    iva: numeric('iva', { precision: 6, scale: 4 }), // alícuota (0.21, 0.105, 0)
    totalConIva: numeric('total_con_iva', { precision: 16, scale: 2 }), // VALOR TOTAL (con IVA)
    usuarioId: integer('usuario_id')
      .notNull()
      .references(() => usuarios.id),
    creadoEn: timestamp('creado_en', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_compras_proveedor').on(t.proveedorId),
    index('idx_compras_fecha').on(t.fecha.desc()),
    uniqueIndex('uq_compras_numero_producto_renglon').on(t.numero, t.producto3c, t.renglon),
  ],
);

// ─────────────────────────────────────────────────────────────────────────────
// Inventarios (conteo físico / stock-take). Una "hoja" por depósito y fecha que se
// llena con lo contado; al confirmar genera los AJUSTE (contra el balde 101) para
// dejar el stock exacto en lo contado. Reusa la misma lógica que import:inventario.
// ─────────────────────────────────────────────────────────────────────────────
export const inventarios = pgTable('inventarios', {
  id: serial('id').primaryKey(),
  ubicacionId: integer('ubicacion_id')
    .notNull()
    .references(() => ubicaciones.id), // depósito que se cuenta
  fecha: date('fecha').notNull(),
  estado: varchar('estado', { length: 16 }).notNull().default('BORRADOR'), // 'BORRADOR'|'CONFIRMADO'|'ANULADO'
  familias: jsonb('familias'), // string[] de familias incluidas al armar la hoja (referencia)
  observaciones: text('observaciones'),
  usuarioId: integer('usuario_id')
    .notNull()
    .references(() => usuarios.id),
  creadoEn: timestamp('creado_en', { withTimezone: true }).notNull().defaultNow(),
  confirmadoEn: timestamp('confirmado_en', { withTimezone: true }),
  confirmadoPor: integer('confirmado_por').references(() => usuarios.id),
  // AJUSTE(s) generados al confirmar (para trazar el efecto del inventario en el stock).
  movimientoEntradaId: bigint('movimiento_entrada_id', { mode: 'number' }).references(() => movimientos.id),
  movimientoSalidaId: bigint('movimiento_salida_id', { mode: 'number' }).references(() => movimientos.id),
});

// Renglón de la hoja: un producto a contar. cantidad_contada NULL = todavía no contado
// (al confirmar se saltea, NO se toma como 0 → un olvido no borra stock).
export const inventarioLineas = pgTable(
  'inventario_lineas',
  {
    id: serial('id').primaryKey(),
    inventarioId: integer('inventario_id')
      .notNull()
      .references(() => inventarios.id, { onDelete: 'cascade' }),
    producto3c: varchar('producto_3c', { length: 32 })
      .notNull()
      .references(() => productos.codigo3c),
    unidad: varchar('unidad', { length: 16 }).notNull(),
    cantidadContada: numeric('cantidad_contada', { precision: 12, scale: 3 }), // NULL = sin contar
  },
  (t) => [
    index('idx_inv_linea_inv').on(t.inventarioId),
    uniqueIndex('uq_inv_linea').on(t.inventarioId, t.producto3c),
  ],
);

// ─────────────────────────────────────────────────────────────────────────────
// Indicadores mensuales de carga manual: ventas del mes e inflación oficial.
//
// No salen de 3c ni de ningún sync — los carga el área de compras a principio de mes
// (decisión de J, 2026-08-03). Van juntos en una fila porque se cargan juntos, en la misma
// pantalla y de una sentada; separarlos en dos tablas solo duplicaría el ABM.
//
// Los dos campos son nullable a propósito: podés tener la inflación publicada y todavía no
// el cierre de ventas, o al revés. NULL es "no lo sé", y el informe lo muestra como "—" en
// vez de inventar un cero.
// ─────────────────────────────────────────────────────────────────────────────
export const indicadoresMensuales = pgTable('indicadores_mensuales', {
  periodo: varchar('periodo', { length: 7 }).primaryKey(), // 'YYYY-MM'
  ventas: numeric('ventas', { precision: 16, scale: 2 }), // ventas totales del mes
  // FRACCIÓN, no porcentaje: 0.025 = 2,5%. Igual que todas las variaciones de la app.
  // Es LO QUE SE TIPEÓ; qué significa lo dice `inflacionModo`. La serie mensual que consume
  // el informe se deriva al servir (ver services/indicadores.service.ts).
  inflacion: numeric('inflacion', { precision: 8, scale: 6 }),
  // 'MENSUAL' = variación del mes · 'ACUMULADA' = acumulada del año calendario (base 0 en
  // diciembre del año anterior), que es la otra forma en que la publica el INDEC.
  inflacionModo: text('inflacion_modo').notNull().default('MENSUAL'),
  usuarioId: integer('usuario_id')
    .notNull()
    .references(() => usuarios.id),
  actualizadoEn: timestamp('actualizado_en', { withTimezone: true }).notNull().defaultNow(),
});

// ─────────────────────────────────────────────────────────────────────────────
// ESPEJO de los movimientos de 3c.
//
// Lo que el encargado de depósito cargó en 3c, tal cual, para poder comparar contra lo que
// la app del compañero dice que se despachó (medición de desempeño pedida por J el
// 2026-09-08: no mide si despachó lo que se le pidió, mide si lo que sacó quedó registrado).
//
// ⚠ Es una tabla ESPEJO, NO movimientos de la app: no toca stock, no tiene correlativo
// propio y no entra a `stock_actual`. Antes esto no se podía —cargar los movimientos de 3c
// junto con los sincronizados descontaba el stock dos veces, por eso el procedimiento era
// "anular lo sincronizado antes de importar"—. Desde el 2026-09-08 el stock lo fija la foto
// de 3c cada hora, así que los movimientos de 3c ya no le hacen falta a nadie para stock:
// pueden vivir al costado, solo para auditoría y para esta medición.
//
// Sin FK a `productos` ni a `ubicaciones` a propósito: es un espejo fiel de lo que dice 3c,
// aunque traiga un código que todavía no dimos de alta. Si le pusiéramos FK, un artículo
// nuevo tiraría abajo la importación entera.
export const movimientos3c = pgTable(
  'movimientos_3c',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    fecha: date('fecha').notNull(),
    // Número de 3c, ej. 'X 0001-00005991'. Se repite por cada renglón del documento.
    numero: varchar('numero', { length: 64 }).notNull(),
    // Renglón dentro del documento: 3c no lo numera, lo asigna el importador por orden de
    // aparición. Junto con (numero, producto) hace la clave que evita duplicar al reimportar.
    renglon: integer('renglon').notNull().default(1),
    // Rint / ReMe / Fcpr / NCC, tal cual viene de 3c (sin traducir a nuestros tipos).
    tipoDoc: varchar('tipo_doc', { length: 16 }).notNull(),
    origenDep3c: integer('origen_dep_3c'),
    destinoDep3c: integer('destino_dep_3c'),
    producto3c: varchar('producto_3c', { length: 32 }).notNull(),
    cantidad: numeric('cantidad', { precision: 14, scale: 4 }).notNull(),
    unidad: varchar('unidad', { length: 16 }),
    // Usuario de 3c que cargó el documento, cuando el export lo trae.
    usuario3c: varchar('usuario_3c', { length: 64 }),
    importadoEn: timestamp('importado_en', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_mov3c_numero_producto_renglon').on(t.numero, t.producto3c, t.renglon),
    index('idx_mov3c_fecha').on(t.fecha),
    index('idx_mov3c_destino').on(t.destinoDep3c),
  ],
);

// ─────────────────────────────────────────────────────────────────────────────
// Revisión manual de un abastecimiento (decisión de J 2026-09-09).
//
// La regla automática (horma / tolerancia según unidad) PROPONE; la persona DISPONE. Cada
// caso marcado se puede revisar de a uno y decir "esto estuvo bien" o "esto estuvo mal", y
// esa marca le gana a la regla en el indicador. Sin esto, cada producto mal parametrizado
// obliga a discutir el número entero en vez de corregir el caso.
//
// La clave del caso es (fecha, área, producto): la misma unidad de análisis del cruce, así
// la revisión sobrevive a que se recalcule el reporte.
// ─────────────────────────────────────────────────────────────────────────────
export const abastecimientoRevisiones = pgTable(
  'abastecimiento_revisiones',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    fecha: date('fecha').notNull(),
    areaDep3c: integer('area_dep_3c').notNull(),
    producto3c: varchar('producto_3c', { length: 32 }).notNull(),
    veredicto: varchar('veredicto', { length: 8 }).notNull(), // 'BIEN' | 'MAL'
    nota: text('nota'),
    usuarioId: integer('usuario_id')
      .notNull()
      .references(() => usuarios.id),
    revisadoEn: timestamp('revisado_en', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Una sola revisión vigente por caso: revisar de nuevo pisa la anterior.
    uniqueIndex('uq_abast_revision').on(t.fecha, t.areaDep3c, t.producto3c),
    index('idx_abast_revision_fecha').on(t.fecha),
  ],
);

// El check "revisado" de la alerta de abastecimiento atípico (consumo real, J 2026-10-22).
// Misma clave que el caso de la alerta: un abastecimiento = (día, área, producto).
export const consumoAlertaRevisiones = pgTable(
  'consumo_alerta_revisiones',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    fecha: date('fecha').notNull(),
    areaDep3c: integer('area_dep_3c').notNull(),
    producto3c: varchar('producto_3c', { length: 32 }).notNull(),
    nota: text('nota'),
    usuarioId: integer('usuario_id')
      .notNull()
      .references(() => usuarios.id),
    revisadoEn: timestamp('revisado_en', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_consumo_alerta_revision').on(t.fecha, t.areaDep3c, t.producto3c),
    index('idx_consumo_alerta_revision_fecha').on(t.fecha),
  ],
);
