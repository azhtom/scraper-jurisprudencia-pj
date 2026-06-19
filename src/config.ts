/**
 * Configuracion central del scraper.
 *
 * Todo lo que se podria querer ajustar (URLs, tiempos de espera, reintentos,
 * carpetas de salida) vive aca para no tener "numeros magicos" desperdigados
 * por el codigo. Cada valor se puede sobreescribir con una variable de entorno.
 */

function envNum(nombre: string, porDefecto: number): number {
  const v = process.env[nombre];
  if (!v) return porDefecto;
  const n = Number(v);
  return Number.isFinite(n) ? n : porDefecto;
}

export const config = {
  // Sitio objetivo: Jurisprudencia Nacional Sistematizada (Poder Judicial del Peru).
  baseUrl: process.env.BASE_URL ?? 'https://jurisprudencia.pj.gob.pe/jurisprudenciaweb',

  // Rutas relativas al baseUrl. Es una app JSF (Mojarra + RichFaces):
  // - inicio.xhtml    -> contiene el formulario de busqueda con todos los filtros.
  // - resultado.xhtml -> muestra los resultados de una busqueda ya realizada.
  paginaInicio: '/faces/page/inicio.xhtml',
  paginaResultado: '/faces/page/resultado.xhtml',

  // Cabeceras para que el servidor nos trate como un navegador normal.
  userAgent:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  acceptLanguage: 'es-PE,es;q=0.9',

  // Tiempos (en milisegundos).
  timeoutMs: envNum('TIMEOUT_MS', 45_000),
  // Pausa base entre peticiones para no saturar el servidor.
  delayEntrePeticionesMs: envNum('DELAY_MS', 1_200),

  // Reintentos con backoff exponencial (sirve sobre todo para los 429).
  reintentos: {
    maxIntentos: envNum('MAX_INTENTOS', 5),
    // espera = baseMs * (factor ^ intento), topada en maxMs, mas un jitter aleatorio.
    baseMs: envNum('BACKOFF_BASE_MS', 1_000),
    factor: envNum('BACKOFF_FACTOR', 2),
    maxMs: envNum('BACKOFF_MAX_MS', 60_000),
  },

  // Carpetas de salida.
  salida: {
    raiz: process.env.OUT_DIR ?? 'salida',
    pdfs: 'pdfs',
    datosJson: 'documentos.json',
    fallidos: 'descargas-fallidas.json',
  },

  // Resultados que muestra la app por pagina (10 resoluciones por pagina).
  // Solo se usa para estimar el total de paginas a partir del total de resultados.
  resultadosPorPagina: 10,

  // Contenedor donde la app inyecta los resultados (id JSF del panel).
  idPanel: 'formBuscador:panel',
};

export type Config = typeof config;
