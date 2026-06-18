import * as cheerio from 'cheerio';
import { HttpClient } from '../http/client';
import { config } from '../config';
import { log } from '../util/logger';
import { leerFormulario, extraerParametrosBoton, FormularioJsf } from '../jsf/form';

/**
 * Filtros de busqueda. Todos son opcionales; lo unico que conviene fijar es la
 * corte (1 = Suprema, 2 = Superior). El resto en blanco / "0" significa "todos".
 */
export interface Filtros {
  corte?: string; // "1" Suprema | "2" Superior
  anio?: string; // "" = todos
  especialidad?: string; // "0" = todas
  distrito?: string; // "0" = todos
  sala?: string; // "0" = todas
  nroExpediente?: string;
  palabraClave?: string;
  texto?: string; // busqueda de texto libre en el contenido
}

/**
 * Maneja la conversacion con el buscador JSF: abre la sesion, ubica el boton
 * "Buscar" del formulario y envia la busqueda pagina por pagina.
 */
export class Buscador {
  private formInicial!: FormularioJsf;
  private paramsBoton!: Record<string, string>;
  private clavePagina!: string; // nombre del parametro que controla la pagina

  constructor(private readonly http: HttpClient) {}

  /**
   * Abre la pagina de inicio para obtener la cookie de sesion, el ViewState y
   * los parametros del boton "Buscar" (que JSF genera dinamicamente).
   */
  async iniciarSesion(): Promise<void> {
    log.info('Abriendo la pagina de inicio para crear la sesion...');
    const res = await this.http.get(config.paginaInicio);
    if (res.status !== 200) {
      throw new Error(`La pagina de inicio respondio HTTP ${res.status}`);
    }

    this.formInicial = leerFormulario(res.data);
    this.paramsBoton = this.ubicarBotonBuscar(res.data);
    this.clavePagina = this.detectarClavePagina(this.paramsBoton);

    log.debug(`ViewState inicial: ${this.formInicial.viewState}`);
    log.debug(`Parametros del boton Buscar: ${JSON.stringify(this.paramsBoton)}`);
    log.ok('Sesion lista.');
  }

  /**
   * Realiza la busqueda y devuelve el HTML de la pagina de resultados pedida.
   *
   * La app no usa un parametro de pagina "limpio": reenvia el formulario
   * completo de inicio con los parametros del boton, cambiando solo el numero
   * de pagina. Por eso clonamos los campos base y ajustamos lo necesario.
   */
  async buscarPagina(filtros: Filtros, pagina: number): Promise<string> {
    if (!this.formInicial) {
      throw new Error('Hay que llamar a iniciarSesion() antes de buscar');
    }

    const campos: Record<string, string> = { ...this.formInicial.campos };

    // Aplicamos filtros (solo los que el usuario haya definido).
    if (filtros.corte !== undefined) campos['formBuscador:buCorte'] = filtros.corte;
    if (filtros.anio !== undefined) campos['formBuscador:buAnio'] = filtros.anio;
    if (filtros.especialidad !== undefined)
      campos['formBuscador:buEspecialidad'] = filtros.especialidad;
    if (filtros.distrito !== undefined) campos['formBuscador:buDistrito'] = filtros.distrito;
    if (filtros.sala !== undefined) campos['formBuscador:buSala'] = filtros.sala;
    if (filtros.nroExpediente !== undefined)
      campos['formBuscador:buNroExpediente'] = filtros.nroExpediente;
    if (filtros.texto !== undefined) campos['formBuscador:txtBusqueda'] = filtros.texto;

    // Parametros del boton + numero de pagina.
    Object.assign(campos, this.paramsBoton);
    campos[this.clavePagina] = String(pagina);

    log.info(`Buscando pagina ${pagina}...`);
    const res = await this.http.postForm(
      config.paginaInicio,
      campos,
      config.paginaInicio,
    );
    if (res.status !== 200) {
      throw new Error(`La busqueda respondio HTTP ${res.status}`);
    }

    // El servidor responde con la vista de resultados, que trae un ViewState
    // nuevo. Lo refrescamos para que las siguientes peticiones sean validas.
    this.refrescarViewState(res.data);
    return res.data;
  }

  /**
   * Busca el boton "Buscar" de la pestaña general y devuelve sus parametros.
   * Hay dos botones (busqueda general y especializada); nos quedamos con el
   * general, que es el que NO marca `busqueda=especializada`.
   */
  private ubicarBotonBuscar(html: string): Record<string, string> {
    const $ = cheerio.load(html);
    const candidatos: Record<string, string>[] = [];

    $('input[type="image"], a[onclick], input[type="submit"]').each((_, el) => {
      const onclick = $(el).attr('onclick') ?? '';
      if (!onclick.includes('forward') || !onclick.includes('buscar')) return;
      const params = extraerParametrosBoton(onclick);
      if (params && params['forward'] === 'buscar') candidatos.push(params);
    });

    if (candidatos.length === 0) {
      throw new Error('No se encontro el boton Buscar en la pagina de inicio');
    }

    // Preferimos el boton de busqueda general (sin "especializada").
    const general = candidatos.find((p) => p['busqueda'] !== 'especializada');
    return general ?? candidatos[0];
  }

  /**
   * Heuristica para saber que parametro del boton controla la pagina: es el
   * unico cuyo valor es un numero "pequeño" (1) frente al tamaño de pagina (21),
   * el orden (DESC) o la categoria (Principal).
   */
  private detectarClavePagina(params: Record<string, string>): string {
    const porValorUno = Object.entries(params).find(
      ([clave, valor]) => valor === '1' && clave.startsWith('formBuscador:'),
    );
    if (porValorUno) return porValorUno[0];

    // Respaldo: el ultimo parametro generado suele ser el de la pagina.
    const claves = Object.keys(params).filter((k) => k.startsWith('formBuscador:j_idt'));
    if (claves.length) return claves[claves.length - 1];

    throw new Error('No se pudo identificar el parametro de paginacion');
  }

  /** Toma el ViewState de la ultima respuesta para mantener la sesion al dia. */
  private refrescarViewState(html: string): void {
    const m = html.match(/name="javax\.faces\.ViewState"[^>]*value="([^"]*)"/);
    if (m) {
      this.formInicial.campos['javax.faces.ViewState'] = m[1];
      this.formInicial.viewState = m[1];
    }
  }
}
