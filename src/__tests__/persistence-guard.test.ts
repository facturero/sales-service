import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Guardias del guardado, como en projects-service. Son revisiones por heurística: protegen de que alguien deshaga sin darse cuenta lo
 * que hace correcto al repositorio de MySQL (que las pruebas en memoria no ejercitan).
 */
function leerCodigo(ruta: string): string {
  return readFileSync(ruta, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

const codigo = leerCodigo(join(process.cwd(), 'src', 'infrastructure', 'persistence', 'repositories.ts'));

function cuerpo(metodo: string): string {
  const inicio = codigo.indexOf(`async ${metodo}(`);
  expect(inicio, `no se encontró ${metodo}`).toBeGreaterThan(-1);
  const fin = codigo.indexOf('\n    async ', inicio + 10);
  return codigo.slice(inicio, fin === -1 ? undefined : fin);
}

describe('los repositorios guardan por clave primaria', () => {
  it('no usan `upsert`: el ON DUPLICATE KEY de MySQL reacciona a cualquier índice único y pisaría otra fila', () => {
    expect(/\.upsert\(/.test(codigo)).toBe(false);
  });
});

describe('las lecturas que deciden algo antes de escribir llevan bloqueo', () => {
  // Sin FOR UPDATE, dos personas que guardan la misma cotización leen la misma versión, ninguna recibe 409 y la segunda pisa a la
  // primera; dos «siguiente número» a la vez darían el mismo número a dos cotizaciones.
  it.each(['findByIdForUpdate', 'next', 'findExpiredSent'])('%s usa `lock: tx.LOCK.UPDATE`', (metodo) => {
    expect(/lock:\s*tx\.LOCK\.UPDATE/.test(cuerpo(metodo))).toBe(true);
  });

  it('el proceso de vencimiento salta las filas que otra réplica ya tiene (SKIP LOCKED)', () => {
    expect(/skipLocked:\s*true/.test(cuerpo('findExpiredSent'))).toBe(true);
  });
});
