import { describe, expect, it } from 'vitest';
import {
  detectarAlertas,
  lunesDe,
  mediana,
  corregirPorConteo,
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

describe('corregirPorConteo', () => {
  const S = '2026-10-12';

  it('sin conteo, el consumo real es lo abastecido', () => {
    expect(corregirPorConteo([{ semana: S, producto3c: '418', abastecido: 1600 }], [])).toEqual([
      { semana: S, producto3c: '418', abastecido: 1600, conteoMas: 0, conteoSinExplicar: 0, conteoMenos: 0, consumoReal: 1600 },
    ]);
  });

  it('el caso de J: abastecen 5000 en vez de 500 y el conteo del domingo encuentra 4500 de más', () => {
    const [f] = corregirPorConteo(
      [{ semana: S, producto3c: '511', abastecido: 5000 }],
      [{ semana: S, producto3c: '511', positivo: 4500, negativo: 0 }],
    );
    expect(f).toMatchObject({ abastecido: 5000, conteoMas: 4500, consumoReal: 500 });
  });

  it('la corrección es por PRODUCTO: suma lo de todas las áreas y no reparte', () => {
    // El repository ya manda una fila por (semana, producto) con el neto de todas las áreas.
    const r = corregirPorConteo(
      [
        { semana: S, producto3c: '380', abastecido: 300 },
        { semana: S, producto3c: '380', abastecido: 100 },
      ],
      [{ semana: S, producto3c: '380', positivo: 40, negativo: 0 }],
    );
    expect(r).toEqual([expect.objectContaining({ abastecido: 400, conteoMas: 40, consumoReal: 360 })]);
  });

  it('el faltante (ajuste negativo) va aparte y NO cambia el consumo', () => {
    const [f] = corregirPorConteo(
      [{ semana: S, producto3c: '380', abastecido: 200 }],
      [{ semana: S, producto3c: '380', positivo: 0, negativo: 20 }],
    );
    expect(f).toMatchObject({ conteoMenos: 20, conteoMas: 0, consumoReal: 200 });
  });

  it('tope en 0: si el conteo encontró más de lo que salió, el resto queda sin explicar', () => {
    const [f] = corregirPorConteo(
      [{ semana: S, producto3c: '511', abastecido: 100 }],
      [{ semana: S, producto3c: '511', positivo: 5000, negativo: 0 }],
    );
    expect(f).toMatchObject({ conteoMas: 100, conteoSinExplicar: 4900, consumoReal: 0 });
  });

  it('el JAMÓN CRUDO: una semana sin salidas pero con faltante queda a la vista en su producto', () => {
    const r = corregirPorConteo([], [{ semana: '2026-11-30', producto3c: '419', positivo: 0, negativo: 7.79 }]);
    expect(r).toEqual([
      { semana: '2026-11-30', producto3c: '419', abastecido: 0, conteoMas: 0, conteoSinExplicar: 0, conteoMenos: 7.79, consumoReal: 0 },
    ]);
  });

  it('una semana con más devolución que salida no da consumo negativo', () => {
    const [f] = corregirPorConteo([{ semana: S, producto3c: '419', abastecido: -30 }], []);
    expect(f).toBeUndefined(); // nada que mostrar: ni consumo ni conteo
  });

  it('el conteo de otra semana no se mezcla', () => {
    const r = corregirPorConteo(
      [{ semana: S, producto3c: '511', abastecido: 100 }],
      [{ semana: '2026-10-19', producto3c: '511', positivo: 50, negativo: 0 }],
    );
    expect(r.find((f) => f.semana === S)).toMatchObject({ conteoMas: 0, consumoReal: 100 });
    expect(r.find((f) => f.semana === '2026-10-19')).toMatchObject({ abastecido: 0, conteoSinExplicar: 50 });
  });

  it('domingo + lunes de la misma semana se suman', () => {
    const [f] = corregirPorConteo(
      [{ semana: S, producto3c: '511', abastecido: 1000 }],
      [
        { semana: S, producto3c: '511', positivo: 100, negativo: 0 },
        { semana: S, producto3c: '511', positivo: 50, negativo: 10 },
      ],
    );
    expect(f).toMatchObject({ conteoMas: 150, conteoMenos: 10, consumoReal: 850 });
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
