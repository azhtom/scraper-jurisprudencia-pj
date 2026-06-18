import * as cheerio from 'cheerio';
import { extraerParametrosBoton } from '../jsf/form';

/**
 * Referencia a un PDF asociado a un documento. El sitio puede exponer la
 * descarga de dos formas y soportamos ambas:
 *  - "href": un enlace directo a un recurso/servlet que devuelve el PDF.
 *  - "jsf":  un boton/enlace que dispara una accion JSF (POST) y devuelve el PDF.
 */
export interface RefPdf {
  tipo: 'href' | 'jsf';
  href?: string;
  params?: Record<string, string>;
}

/** Un documento (resolucion) extraido de la pagina de resultados. */
export interface Documento {
  /** Id estable si lo encontramos (numero de resolucion o expediente). */
  id: string;
  pagina: number;
  /** Metadatos por etiqueta (ej: "Expediente", "Sumilla", "Fecha"...). */
  campos: Record<string, string>;
  /** Texto completo del bloque, util como respaldo. */
  texto: string;
  /** Como descargar el PDF, si se detecto un enlace. */
  pdf?: RefPdf;
}

/**
 * Contenedor de resultados dentro de la pagina. La app inyecta los resultados
 * en `formBuscador:panel`. Si en una calibracion contra el HTML real el
 * selector cambia, se ajusta unicamente aca.
 */
const SELECTOR_PANEL = '#formBuscador\\:panel';

/**
 * Extrae los documentos de la pagina de resultados.
 *
 * Estrategia: cada resolucion se renderiza como un bloque dentro del panel de
 * resultados (tipicamente filas de una tabla RichFaces). Por cada bloque
 * recolectamos su texto, pares "etiqueta: valor" y cualquier enlace a PDF.
 */
export function parsearResultados(html: string, pagina: number): Documento[] {
  const $ = cheerio.load(html);

  let panel = $(SELECTOR_PANEL);
  if (panel.length === 0 || panel.children().length === 0) {
    // Respaldo: algunos render colocan los resultados en una tabla con id
    // que contiene "panel" o en el contenedor principal de la columna.
    panel = $('[id*="panel"]').filter((_, el) => $(el).find('a, table, tr').length > 0).first();
  }
  if (panel.length === 0) panel = $('body');

  const documentos: Documento[] = [];

  // Cada fila de la tabla de resultados es un documento. Si el sitio usa otra
  // estructura (lista de paneles), tambien capturamos bloques con enlaces.
  const filas = panel.find('table tbody > tr');
  const bloques = filas.length ? filas : panel.find('div').filter((_, el) => {
    const t = $(el).text().trim();
    return t.length > 40 && $(el).find('a').length > 0;
  });

  bloques.each((i, el) => {
    const $el = $(el);
    const texto = limpiar($el.text());
    if (!texto) return;

    const campos = extraerCampos(texto);
    const pdf = extraerPdf($, $el);
    const id = elegirId(campos, texto, pagina, i);

    documentos.push({ id, pagina, campos, texto, pdf });
  });

  return documentos;
}

/**
 * Detecta cuantas paginas de resultados hay. RichFaces suele mostrar un
 * "dataScroller" con el numero de paginas; tambien intentamos leer el total
 * de resultados para calcularlo.
 */
export function detectarTotalPaginas(html: string, porPagina: number): number | null {
  const $ = cheerio.load(html);

  // 1) Numeros de pagina en el scroller.
  const numeros: number[] = [];
  $('[id*="scroller"] a, [class*="dataScroller"] a, [class*="rf-ds"] a').each((_, el) => {
    const n = Number($(el).text().trim());
    if (Number.isInteger(n)) numeros.push(n);
  });
  if (numeros.length) return Math.max(...numeros);

  // 2) Texto del tipo "123 resultados" / "de 123".
  const m = $.root().text().match(/(\d+)\s+resultados?/i) || $.root().text().match(/de\s+(\d+)/i);
  if (m) {
    const total = Number(m[1]);
    if (Number.isFinite(total) && total > 0) return Math.ceil(total / porPagina);
  }

  return null;
}

/** Quita espacios repetidos y recorta. */
function limpiar(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * Saca pares "Etiqueta: valor" del texto de un bloque. Es tolerante: si no hay
 * etiquetas claras, igual queda el texto completo en el documento.
 */
function extraerCampos(texto: string): Record<string, string> {
  const campos: Record<string, string> = {};
  const etiquetas = [
    'Expediente',
    'N° Expediente',
    'Numero',
    'Resolución',
    'Sumilla',
    'Materia',
    'Especialidad',
    'Sala',
    'Corte',
    'Fecha',
    'Tipo',
    'Distrito',
  ];
  for (const etq of etiquetas) {
    const re = new RegExp(`${etq}\\s*:?\\s*([^|]+?)(?=(${etiquetas.join('|')})\\s*:|$)`, 'i');
    const m = texto.match(re);
    if (m && m[1]) campos[etq] = limpiar(m[1]);
  }
  return campos;
}

/** Busca el enlace al PDF dentro del bloque (href directo u onclick JSF). */
function extraerPdf($: cheerio.CheerioAPI, $bloque: cheerio.Cheerio<any>): RefPdf | undefined {
  // 1) Enlace directo a un PDF.
  const directo = $bloque
    .find('a[href]')
    .filter((_, a) => /\.pdf|pdf|descarga|resolucion|stream/i.test($(a).attr('href') ?? ''))
    .first();
  if (directo.length) {
    return { tipo: 'href', href: directo.attr('href') ?? '' };
  }

  // 2) Accion JSF en un onclick (mojarra.jsfcljs) que abre/descarga la resolucion.
  const conOnclick = $bloque
    .find('a[onclick], input[onclick], button[onclick]')
    .filter((_, a) => /resolucion|pdf|descarga|ver/i.test($(a).attr('onclick') ?? ''))
    .first();
  if (conOnclick.length) {
    const params = extraerParametrosBoton(conOnclick.attr('onclick') ?? '');
    if (params) return { tipo: 'jsf', params };
  }

  return undefined;
}

/** Elige un id legible para el documento (y para nombrar el PDF). */
function elegirId(
  campos: Record<string, string>,
  texto: string,
  pagina: number,
  indice: number,
): string {
  const candidato =
    campos['Expediente'] || campos['N° Expediente'] || campos['Resolución'] || campos['Numero'];
  if (candidato) return candidato;

  // Patron tipico de expediente: 12345-2023-...
  const m = texto.match(/\d{2,6}-\d{4}[-\w]*/);
  if (m) return m[0];

  return `p${pagina}-${indice + 1}`;
}
