import * as cheerio from 'cheerio';
import { HttpClient } from '../http/client';
import { config } from '../config';
import { log } from '../util/logger';
import { leerFormulario, extraerParametrosBoton, FormularioJsf } from '../jsf/form';
import { parsearRespuestaParcial } from '../jsf/partial';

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
  texto?: string; // busqueda de texto libre en el contenido
}

/**
 * Maneja toda la conversacion con el buscador JSF:
 *
 *  1. iniciarSesion(): abre inicio.xhtml para tomar la cookie de sesion, el
 *     ViewState y los parametros que genera el boton "Buscar".
 *  2. buscar():        envia la busqueda (POST a inicio.xhtml). El servidor
 *     responde con un 302 y, tras seguirlo, se obtiene la pagina 1 de
 *     resultados (resultado.xhtml).
 *  3. paginar():       las paginas siguientes se piden con una peticion AJAX
 *     de RichFaces (dataScroller) que devuelve un "partial-response".
 */
export class Buscador {
  private formInicio!: FormularioJsf;
  private paramsBoton!: Record<string, string>;
  private clavePagina!: string;

  // Estado de la vista de resultados (para paginar por AJAX).
  private formResultado: FormularioJsf | null = null;
  private idsScroller: string[] = [];

  constructor(private readonly http: HttpClient) {}

  /** Abre inicio.xhtml y prepara la sesion. */
  async iniciarSesion(): Promise<void> {
    log.info('Abriendo la pagina de inicio para crear la sesion...');
    const res = await this.http.get(config.paginaInicio);
    if (res.status !== 200) {
      throw new Error(`La pagina de inicio respondio HTTP ${res.status}`);
    }

    this.formInicio = leerFormulario(res.data);
    this.paramsBoton = this.ubicarBotonBuscar(res.data);
    this.clavePagina = this.detectarClavePagina(this.paramsBoton);

    log.debug(`ViewState inicial: ${this.formInicio.viewState}`);
    log.debug(`Parametros del boton Buscar: ${JSON.stringify(this.paramsBoton)}`);
    log.ok('Sesion lista.');
  }

  /**
   * Envia la busqueda y devuelve el HTML de la primera pagina de resultados.
   * El cliente HTTP sigue el redirect 302 (forzando https) hasta resultado.xhtml.
   */
  async buscar(filtros: Filtros): Promise<string> {
    if (!this.formInicio) {
      throw new Error('Hay que llamar a iniciarSesion() antes de buscar');
    }

    const campos: Record<string, string> = { ...this.formInicio.campos };
    this.aplicarFiltros(campos, filtros);
    Object.assign(campos, this.paramsBoton);
    campos[this.clavePagina] = '1';

    log.info('Enviando la busqueda...');
    // El POST responde con un 302. NO lo seguimos automaticamente: dejamos que
    // el "cookie jar" capture la cookie de sesion que el 302 reestablece y luego
    // pedimos la pagina de resultados aparte. Si se sigue el redirect en la
    // misma peticion, el GET puede ir con la sesion equivocada y volver vacio.
    const post = await this.http.postForm(config.paginaInicio, campos, config.paginaInicio, {
      maxRedirects: 0,
    });
    if (post.status !== 302 && post.status !== 200) {
      throw new Error(`La busqueda respondio HTTP ${post.status}`);
    }

    const res = await this.http.get(config.paginaResultado);
    if (res.status !== 200) {
      throw new Error(`La pagina de resultados respondio HTTP ${res.status}`);
    }

    // Guardamos el formulario de la vista de resultados para poder paginar.
    this.formResultado = leerFormulario(res.data);
    this.idsScroller = this.detectarScrollers(res.data);
    log.debug(`Scrollers detectados: ${this.idsScroller.join(', ') || '(ninguno)'}`);

    return res.data;
  }

  /**
   * Pide una pagina de resultados distinta de la primera mediante el AJAX del
   * dataScroller de RichFaces. Devuelve el HTML (contenido del partial-response).
   */
  async paginar(pagina: number): Promise<string> {
    if (!this.formResultado) {
      throw new Error('Hay que llamar a buscar() antes de paginar');
    }
    const scroller = this.idsScroller[0];
    if (!scroller) {
      throw new Error('No se detecto el dataScroller para paginar');
    }

    const campos: Record<string, string> = { ...this.formResultado.campos };
    // Parametros de la peticion AJAX de JSF/RichFaces.
    Object.assign(campos, {
      'javax.faces.partial.ajax': 'true',
      'javax.faces.source': scroller,
      'javax.faces.partial.execute': scroller,
      'javax.faces.partial.render': [config.idPanel, ...this.idsScroller].join(' '),
      'org.richfaces.ajax.component': scroller,
      [scroller]: scroller,
      [`${scroller}:page`]: String(pagina),
      'AJAX:EVENTS_COUNT': '1',
    });

    log.info(`Pidiendo pagina ${pagina}...`);
    const res = await this.http.postForm(config.paginaResultado, campos, config.paginaResultado, {
      headers: {
        'Faces-Request': 'partial/ajax',
        'X-Requested-With': 'XMLHttpRequest',
      },
    });
    if (res.status !== 200) {
      throw new Error(`La paginacion respondio HTTP ${res.status}`);
    }

    const parcial = parsearRespuestaParcial(res.data);
    if (parcial.viewState) {
      this.formResultado.campos['javax.faces.ViewState'] = parcial.viewState;
      this.formResultado.viewState = parcial.viewState;
    }
    return parcial.html;
  }

  private aplicarFiltros(campos: Record<string, string>, filtros: Filtros): void {
    if (filtros.corte !== undefined) campos['formBuscador:buCorte'] = filtros.corte;
    if (filtros.anio !== undefined) campos['formBuscador:buAnio'] = filtros.anio;
    if (filtros.especialidad !== undefined)
      campos['formBuscador:buEspecialidad'] = filtros.especialidad;
    if (filtros.distrito !== undefined) campos['formBuscador:buDistrito'] = filtros.distrito;
    if (filtros.sala !== undefined) campos['formBuscador:buSala'] = filtros.sala;
    if (filtros.nroExpediente !== undefined)
      campos['formBuscador:buNroExpediente'] = filtros.nroExpediente;
    if (filtros.texto !== undefined) campos['formBuscador:txtBusqueda'] = filtros.texto;
  }

  /**
   * Ubica el boton "Buscar" de la pestaña general (el que NO marca
   * `busqueda=especializada`) y devuelve sus parametros.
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
    const general = candidatos.find((p) => p['busqueda'] !== 'especializada');
    return general ?? candidatos[0];
  }

  /** El parametro de pagina del boton es el unico cuyo valor es "1". */
  private detectarClavePagina(params: Record<string, string>): string {
    const porValorUno = Object.entries(params).find(
      ([clave, valor]) => valor === '1' && clave.startsWith('formBuscador:'),
    );
    if (porValorUno) return porValorUno[0];
    const claves = Object.keys(params).filter((k) => k.startsWith('formBuscador:j_idt'));
    if (claves.length) return claves[claves.length - 1];
    throw new Error('No se pudo identificar el parametro de pagina');
  }

  /** Detecta los ids de los dataScroller (ej: formBuscador:data1, data2). */
  private detectarScrollers(html: string): string[] {
    const $ = cheerio.load(html);
    const ids = new Set<string>();
    $('.rf-ds[id], [id*="data"][class*="rf-ds"]').each((_, el) => {
      const id = $(el).attr('id');
      if (id && /:data\d+$/.test(id)) ids.add(id);
    });
    // Respaldo por expresion regular sobre el HTML crudo.
    if (ids.size === 0) {
      const re = /id="(formBuscador:data\d+)"/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(html)) !== null) ids.add(m[1]);
    }
    return [...ids];
  }
}
