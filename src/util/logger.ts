/**
 * Logger minimo con marca de tiempo y nivel. Evita una dependencia extra
 * y deja la salida legible para seguir el progreso del scraper.
 */

type Nivel = 'info' | 'ok' | 'warn' | 'error' | 'debug';

const colores: Record<Nivel, string> = {
  info: '\x1b[36m', // cyan
  ok: '\x1b[32m', // verde
  warn: '\x1b[33m', // amarillo
  error: '\x1b[31m', // rojo
  debug: '\x1b[90m', // gris
};
const reset = '\x1b[0m';

const mostrarDebug = process.env.DEBUG === '1' || process.env.DEBUG === 'true';

function escribir(nivel: Nivel, mensaje: string): void {
  if (nivel === 'debug' && !mostrarDebug) return;
  const hora = new Date().toISOString().substring(11, 19);
  const etiqueta = nivel.toUpperCase().padEnd(5);
  const color = colores[nivel];
  const linea = `${color}[${hora}] ${etiqueta}${reset} ${mensaje}`;
  if (nivel === 'error') console.error(linea);
  else console.log(linea);
}

export const log = {
  info: (m: string) => escribir('info', m),
  ok: (m: string) => escribir('ok', m),
  warn: (m: string) => escribir('warn', m),
  error: (m: string) => escribir('error', m),
  debug: (m: string) => escribir('debug', m),
};
