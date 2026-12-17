import { describe, expect, it } from 'vitest';
import {
  detectarAlertas,
  lunesDe,
  mediana,
  repartirAjustes,
  semanaDelAjuste,
  type AbastecimientoDia,
} from '../src/domain/consumo-real.js';

// Consumo real (abastecido − ajuste positivo del conteo, repartido) y alerta de
// abastecimiento atípico. Lógica pura: no toca la DB.

describe('semanas', () => {
  it('lunesDe: cualquier día cae en el lunes de su semana', () => {
    expect(lunesDe('2026-10-12')).toBe('2026-10-12'); // lunes
    expect(lunesDe('2026-10-15')).toBe('2026-10-12'); // jueves
    expect(lunesDe('2026-10-18')).toBe('2026-10-12'); // domingo
  });

  it('el ajuste del DOMINGO cuenta en su semana; el del LUNES, en la que terminó el domingo anterior', () => {
    expect(semanaDelAjuste('2026-10-18')).toBe('2026-10-12'); // domingo → su semana
    expect(semanaDelAjuste('2026-10-12')).toBe('2026-10-05'); // lunes → semana anterior
    expect(semanaDelAjuste('2026-10-14')).toBe('2026-10-12'); // miércoles → su semana
  });
});

describe('repartirAjustes', () => {
  const S = '2026-10-12';

  it('sin ajuste, el consumo real es lo abastecido', () => {
    const { items, sinRepartir } = repartirAjustes([{ semana: S, producto3c: '511', areaDep3c: 48, abastecido: 4900 }], []);
    expect(items).toEqual([
      { semana: S, producto3c: '511', areaDep3c: 48, abastecido: 4900, devuelto: 0, faltante: 0, consumoReal: 4900 },
    ]);
    expect(sinRepartir).toEqual([]);
  });

  it('el caso de J: abastecen 5000 en vez de 500 y el conteo devuelve 4500', () => {
    const { items } = repartirAjustes(
      [{ semana: S, producto3c: '511', areaDep3c: 48, abastecido: 5000 }],
      [{ semana: S, producto3c: '511', positivo: 4500, negativo: 0 }],
    );
    expect(items[0]).toMatchObject({ abastecido: 5000, devuelto: 4500, consumoReal: 500 });
  });

  it('reparte el ajuste positivo en proporción a lo abastecido a cada área', () => {
    const { items } = repartirAjustes(
      [
        { semana: S, producto3c: '380', areaDep3c: 47, abastecido: 300 },
        { semana: S, producto3c: '380', areaDep3c: 49, abastecido: 100 },
      ],
      [{ semana: S, producto3c: '380', positivo: 40, negativo: 0 }],
    );
    expect(items.find((i) => i.areaDep3c === 47)).toMatchObject({ devuelto: 30, consumoReal: 270 });
    expect(items.find((i) => i.areaDep3c === 49)).toMatchObject({ devuelto: 10, consumoReal: 90 });
  });

  it('el ajuste NEGATIVO va aparte (faltante) y NO cambia el consumo', () => {
    const { items } = repartirAjustes(
      [
        { semana: S, producto3c: '380', areaDep3c: 47, abastecido: 300 },
        { semana: S, producto3c: '380', areaDep3c: 49, abastecido: 100 },
      ],
      [{ semana: S, producto3c: '380', positivo: 0, negativo: 20 }],
    );
    expect(items.find((i) => i.areaDep3c === 47)).toMatchObject({ faltante: 15, devuelto: 0, consumoReal: 300 });
    expect(items.find((i) => i.areaDep3c === 49)).toMatchObject({ faltante: 5, devuelto: 0, consumoReal: 100 });
  });

  it('tope: nunca devuelve más de lo abastecido; el exceso queda sin repartir', () => {
    const { items, sinRepartir } = repartirAjustes(
      [{ semana: S, producto3c: '511', areaDep3c: 48, abastecido: 100 }],
      [{ semana: S, producto3c: '511', positivo: 5000, negativo: 0 }],
    );
    expect(items[0]).toMatchObject({ devuelto: 100, consumoReal: 0 });
    expect(sinRepartir).toEqual([{ semana: S, producto3c: '511', positivo: 4900, negativo: 0 }]);
  });

  it('un ajuste de una semana sin abastecimientos de ese producto queda sin repartir', () => {
    const { items, sinRepartir } = repartirAjustes(
      [{ semana: S, producto3c: '511', areaDep3c: 48, abastecido: 100 }],
      [{ semana: S, producto3c: '999', positivo: 10, negativo: 3 }],
    );
    expect(items).toHaveLength(1);
    expect(sinRepartir).toEqual([{ semana: S, producto3c: '999', positivo: 10, negativo: 3 }]);
  });

  it('el ajuste de otra semana no se mezcla', () => {
    const { items, sinRepartir } = repartirAjustes(
      [{ semana: S, producto3c: '511', areaDep3c: 48, abastecido: 100 }],
      [{ semana: '2026-10-19', producto3c: '511', positivo: 50, negativo: 0 }],
    );
    expect(items[0]).toMatchObject({ devuelto: 0, consumoReal: 100 });
    expect(sinRepartir).toHaveLength(1);
  });

  it('varios ajustes de la misma semana se suman (domingo + lunes)', () => {
    const { items } = repartirAjustes(
      [{ semana: S, producto3c: '511', areaDep3c: 48, abastecido: 1000 }],
      [
        { semana: S, producto3c: '511', positivo: 100, negativo: 0 },
        { semana: S, producto3c: '511', positivo: 50, negativo: 10 },
      ],
    );
    expect(items[0]).toMatchObject({ devuelto: 150, faltante: 10, consumoReal: 850 });
  });

  it('redondea a 3 decimales (numeric(12,3)) y la suma de lo devuelto cierra con el ajuste', () => {
    const { items } = repartirAjustes(
      [
        { semana: S, producto3c: '1', areaDep3c: 1, abastecido: 1 },
        { semana: S, producto3c: '1', areaDep3c: 2, abastecido: 1 },
        { semana: S, producto3c: '1', areaDep3c: 3, abastecido: 1 },
      ],
      [{ semana: S, producto3c: '1', positivo: 1, negativo: 0 }],
    );
    for (const i of items) expect(i.devuelto).toBe(0.333);
    expect(items.reduce((s, i) => s + i.devuelto, 0)).toBeCloseTo(1, 2);
  });
});

describe('mediana', () => {
  it('impar, par y vacía', () => {
    expect(mediana([3, 1, 2])).toBe(2);
    expect(mediana([4, 1, 2, 3])).toBe(2.5);
    expect(mediana([])).toBe(0);
  });
});

describe('detectarAlertas', () => {
  // BASE DE TORTA a Pastelería: ~300 por día y un día de 1350 (el 13/10 real).
  const serie: AbastecimientoDia[] = [
    ...['2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09', '2026-10-10', '2026-10-11'].map((fecha, i) => ({
      fecha,
      producto3c: '511',
      areaDep3c: 48,
      cantidad: [300, 350, 250, 300, 500, 400, 450][i]!,
    })),
    { fecha: '2026-10-12', producto3c: '511', areaDep3c: 48, cantidad: 400 },
    { fecha: '2026-10-13', producto3c: '511', areaDep3c: 48, cantidad: 1350 },
  ];

  it('marca el día que supera 3× la mediana de los anteriores', () => {
    const a = detectarAlertas(serie, '2026-10-12', '2026-10-13');
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ fecha: '2026-10-13', cantidad: 1350, mediana: 375, veces: 3.6, muestras: 8 });
  });

  it('no juzga días fuera de [desde, hasta] aunque sean atípicos', () => {
    expect(detectarAlertas(serie, '2026-10-01', '2026-10-12')).toHaveLength(0);
  });

  it('exactamente 3× NO es alerta (tiene que superarlo)', () => {
    const s: AbastecimientoDia[] = [1, 2, 3, 4].map((d) => ({ fecha: `2026-10-0${d}`, producto3c: 'X', areaDep3c: 1, cantidad: 100 }));
    s.push({ fecha: '2026-10-05', producto3c: 'X', areaDep3c: 1, cantidad: 300 });
    expect(detectarAlertas(s, '2026-10-05', '2026-10-05')).toHaveLength(0);
  });

  it('con menos de 4 antecedentes no juzga', () => {
    const s: AbastecimientoDia[] = [1, 2, 3].map((d) => ({ fecha: `2026-10-0${d}`, producto3c: 'X', areaDep3c: 1, cantidad: 10 }));
    s.push({ fecha: '2026-10-05', producto3c: 'X', areaDep3c: 1, cantidad: 1000 });
    expect(detectarAlertas(s, '2026-10-05', '2026-10-05')).toHaveLength(0);
  });

  it('solo mira las 8 semanas anteriores: lo de antes no cuenta como antecedente', () => {
    const s: AbastecimientoDia[] = [1, 2, 3, 4].map((d) => ({ fecha: `2026-08-0${d}`, producto3c: 'X', areaDep3c: 1, cantidad: 10 }));
    s.push({ fecha: '2026-10-05', producto3c: 'X', areaDep3c: 1, cantidad: 1000 }); // > 56 días después
    expect(detectarAlertas(s, '2026-10-05', '2026-10-05')).toHaveLength(0);
  });

  it('cada (producto, área) tiene su propia mediana', () => {
    const base = [1, 2, 3, 4].map((d) => ({ fecha: `2026-10-0${d}`, producto3c: 'X', areaDep3c: 1, cantidad: 100 }));
    const otra = [1, 2, 3, 4].map((d) => ({ fecha: `2026-10-0${d}`, producto3c: 'X', areaDep3c: 2, cantidad: 1000 }));
    const s = [...base, ...otra, { fecha: '2026-10-05', producto3c: 'X', areaDep3c: 2, cantidad: 1000 }];
    expect(detectarAlertas(s, '2026-10-05', '2026-10-05')).toHaveLength(0); // normal para el área 2
  });

  it('suma las filas del mismo día antes de comparar', () => {
    const s: AbastecimientoDia[] = [1, 2, 3, 4].map((d) => ({ fecha: `2026-10-0${d}`, producto3c: 'X', areaDep3c: 1, cantidad: 100 }));
    s.push({ fecha: '2026-10-05', producto3c: 'X', areaDep3c: 1, cantidad: 200 });
    s.push({ fecha: '2026-10-05', producto3c: 'X', areaDep3c: 1, cantidad: 200 }); // 400 en el día
    expect(detectarAlertas(s, '2026-10-05', '2026-10-05')).toHaveLength(1);
  });
});
