/** Pausa la ejecucion durante los milisegundos indicados. */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Calcula la espera de un backoff exponencial con jitter.
 *
 * @param intento  numero de intento ya fallido (0 = primer reintento)
 * @param baseMs   espera base
 * @param factor   factor de crecimiento
 * @param maxMs    tope maximo de espera
 */
export function calcularBackoff(
  intento: number,
  baseMs: number,
  factor: number,
  maxMs: number,
): number {
  const espera = baseMs * Math.pow(factor, intento);
  const topada = Math.min(espera, maxMs);
  // Jitter de +/-20% para que muchas reintentos no caigan a la vez.
  const jitter = topada * 0.2 * (Math.random() * 2 - 1);
  return Math.round(topada + jitter);
}
