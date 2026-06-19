import axios, { AxiosInstance, AxiosResponse, isAxiosError } from 'axios';
import { CookieJar } from 'tough-cookie';
import { wrapper } from 'axios-cookiejar-support';
import { config } from '../config';
import { log } from '../util/logger';
import { sleep, calcularBackoff } from '../util/sleep';

/** Error que se lanza cuando se agotan los reintentos de una peticion. */
export class ErrorReintentosAgotados extends Error {
  constructor(
    public readonly url: string,
    public readonly ultimoEstado: number | undefined,
    public readonly intentos: number,
  ) {
    super(
      `Se agotaron los ${intentos} intentos para ${url}` +
        (ultimoEstado ? ` (ultimo estado HTTP ${ultimoEstado})` : ''),
    );
    this.name = 'ErrorReintentosAgotados';
  }
}

interface OpcionesPeticion {
  /** Numero maximo de intentos. Por defecto el de config. */
  maxIntentos?: number;
  /** Si es false no se aplica la pausa de cortesia previa. */
  conPausa?: boolean;
  /** Cabeceras extra para esta peticion. */
  headers?: Record<string, string>;
  /** Maximo de redirects a seguir en esta peticion (por defecto 5). */
  maxRedirects?: number;
}

/**
 * Cliente HTTP del scraper.
 *
 * Encapsula:
 *  - un "cookie jar" para conservar la sesion JSF (JSESSIONID) entre peticiones,
 *  - cabeceras de navegador,
 *  - una pausa de cortesia entre peticiones,
 *  - reintentos con backoff exponencial pensados para los errores 429.
 */
export class HttpClient {
  private readonly axios: AxiosInstance;
  readonly jar: CookieJar;

  constructor() {
    this.jar = new CookieJar();
    this.axios = wrapper(
      axios.create({
        jar: this.jar,
        baseURL: config.baseUrl,
        timeout: config.timeoutMs,
        // No lanzamos excepcion por codigos de estado: lo decidimos nosotros
        // para poder detectar el 429 y reintentar.
        validateStatus: () => true,
        maxRedirects: 5,
        // El sitio responde al POST de busqueda con un 302 hacia http:// (puerto
        // 80), pero solo sirve por https. Forzamos https al seguir el redirect
        // para que no falle la conexion.
        beforeRedirect: (opciones: Record<string, any>) => {
          if (opciones.protocol === 'http:') {
            opciones.protocol = 'https:';
            opciones.port = 443;
            if (typeof opciones.href === 'string') {
              opciones.href = opciones.href.replace(/^http:/, 'https:');
            }
          }
        },
        headers: {
          'User-Agent': config.userAgent,
          'Accept-Language': config.acceptLanguage,
          Accept:
            'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
      }),
    );
  }

  /** GET de una pagina HTML. */
  async get(url: string, opciones: OpcionesPeticion = {}): Promise<AxiosResponse<string>> {
    return this.pedirConReintentos(
      () => this.axios.get<string>(url, { responseType: 'text' }),
      url,
      opciones,
    );
  }

  /** POST de un formulario (application/x-www-form-urlencoded). */
  async postForm(
    url: string,
    campos: Record<string, string>,
    referer: string,
    opciones: OpcionesPeticion = {},
  ): Promise<AxiosResponse<string>> {
    const cuerpo = new URLSearchParams(campos).toString();
    return this.pedirConReintentos(
      () =>
        this.axios.post<string>(url, cuerpo, {
          responseType: 'text',
          maxRedirects: opciones.maxRedirects,
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Referer: config.baseUrl + referer,
            ...(opciones.headers ?? {}),
          },
        }),
      url,
      opciones,
    );
  }

  /** Descarga de un recurso binario (PDF). */
  async getBinary(
    url: string,
    referer: string,
    opciones: OpcionesPeticion = {},
  ): Promise<AxiosResponse<Buffer>> {
    return this.pedirConReintentos(
      () =>
        this.axios.get<Buffer>(url, {
          responseType: 'arraybuffer',
          headers: { Referer: config.baseUrl + referer },
        }),
      url,
      opciones,
    );
  }

  /**
   * Ejecuta una peticion aplicando pausa de cortesia y reintentos.
   *
   * Reintenta cuando:
   *  - la respuesta es 429 (Too Many Requests) o 5xx,
   *  - o hubo un error de red / timeout.
   *
   * El tiempo de espera crece de forma exponencial. Si el servidor manda la
   * cabecera `Retry-After`, se respeta ese valor en lugar del backoff calculado.
   */
  private async pedirConReintentos<T>(
    intento: () => Promise<AxiosResponse<T>>,
    url: string,
    opciones: OpcionesPeticion,
  ): Promise<AxiosResponse<T>> {
    const maxIntentos = opciones.maxIntentos ?? config.reintentos.maxIntentos;
    let ultimoEstado: number | undefined;

    for (let i = 0; i < maxIntentos; i++) {
      // Pausa de cortesia antes de cada peticion (no en el primer intento si se pide).
      if (opciones.conPausa !== false) {
        await sleep(config.delayEntrePeticionesMs);
      }

      try {
        const respuesta = await intento();
        ultimoEstado = respuesta.status;

        if (respuesta.status === 429 || respuesta.status >= 500) {
          const espera = this.calcularEspera(respuesta, i);
          log.warn(
            `HTTP ${respuesta.status} en ${url}. ` +
              `Reintento ${i + 1}/${maxIntentos} en ${Math.round(espera / 1000)}s...`,
          );
          await sleep(espera);
          continue;
        }

        return respuesta;
      } catch (err) {
        // Error de red, DNS, timeout, conexion cerrada, etc.
        const detalle = isAxiosError(err) ? err.code ?? err.message : String(err);
        const espera = calcularBackoff(
          i,
          config.reintentos.baseMs,
          config.reintentos.factor,
          config.reintentos.maxMs,
        );
        log.warn(
          `Error de red en ${url} (${detalle}). ` +
            `Reintento ${i + 1}/${maxIntentos} en ${Math.round(espera / 1000)}s...`,
        );
        await sleep(espera);
      }
    }

    throw new ErrorReintentosAgotados(url, ultimoEstado, maxIntentos);
  }

  /** Decide cuanto esperar: respeta Retry-After si viene, si no usa backoff. */
  private calcularEspera(respuesta: AxiosResponse, intento: number): number {
    const retryAfter = respuesta.headers['retry-after'];
    if (retryAfter) {
      // Retry-After puede ser segundos o una fecha HTTP.
      const segundos = Number(retryAfter);
      if (Number.isFinite(segundos)) return segundos * 1000;
      const fecha = Date.parse(retryAfter);
      if (!Number.isNaN(fecha)) return Math.max(0, fecha - Date.now());
    }
    return calcularBackoff(
      intento,
      config.reintentos.baseMs,
      config.reintentos.factor,
      config.reintentos.maxMs,
    );
  }
}
