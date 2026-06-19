import * as cheerio from 'cheerio';

/**
 * Utilidades para tratar con un formulario JSF (Mojarra) como el del sitio.
 *
 * JSF es "stateful": cada vista tiene un `javax.faces.ViewState` que hay que
 * reenviar en cada POST, y los botones disparan la navegacion mediante una
 * llamada `mojarra.jsfcljs(...)` que agrega parametros extra al envio. Estos
 * parametros (incluido el id del boton) los genera el servidor y cambian, asi
 * que hay que leerlos del HTML en vez de fijarlos a mano.
 */

export interface FormularioJsf {
  /** id del formulario (ej: "formBuscador"). */
  id: string;
  /** Todos los campos name -> value listos para reenviar. */
  campos: Record<string, string>;
  /** Valor del ViewState de esta vista. */
  viewState: string;
}

/**
 * Lee un formulario JSF del HTML y devuelve todos sus campos (inputs ocultos,
 * inputs de texto, selects y textareas) con sus valores actuales.
 */
export function leerFormulario(html: string, formId = 'formBuscador'): FormularioJsf {
  const $ = cheerio.load(html);
  const form = $(`form#${formId.replace(/:/g, '\\:')}`);
  if (form.length === 0) {
    throw new Error(`No se encontro el formulario "${formId}" en la pagina`);
  }

  const campos: Record<string, string> = {};

  form.find('input').each((_, el) => {
    const name = $(el).attr('name');
    if (!name) return;
    const type = ($(el).attr('type') ?? 'text').toLowerCase();
    // Los botones/imagenes se agregan aparte segun cual se "pulse".
    if (['submit', 'button', 'image', 'reset'].includes(type)) return;
    if (['checkbox', 'radio'].includes(type)) {
      // El backend JSF de este sitio espera recibir tambien las casillas sin
      // marcar (con valor vacio), a diferencia de un navegador normal. Si no se
      // envian, la busqueda vuelve sin resultados.
      campos[name] =
        $(el).attr('checked') !== undefined ? $(el).attr('value') ?? 'on' : '';
      return;
    }
    campos[name] = $(el).attr('value') ?? '';
  });

  form.find('select').each((_, el) => {
    const name = $(el).attr('name');
    if (!name) return;
    const seleccionada = $(el).find('option[selected]').first();
    const opcion = seleccionada.length
      ? seleccionada
      : $(el).find('option').first();
    campos[name] = opcion.attr('value') ?? '';
  });

  form.find('textarea').each((_, el) => {
    const name = $(el).attr('name');
    if (!name) return;
    campos[name] = $(el).text() ?? '';
  });

  const viewState = campos['javax.faces.ViewState'] ?? '';
  if (!viewState) {
    throw new Error('El formulario no tiene javax.faces.ViewState');
  }

  return { id: formId, campos, viewState };
}

/**
 * Extrae los parametros extra que un boton JSF agrega al enviar el formulario.
 *
 * El onclick tiene una forma como:
 *   mojarra.jsfcljs(document.getElementById('formBuscador'),
 *     {'formBuscador:j_idt69':'formBuscador:j_idt69','forward':'buscar', ...},'')
 *
 * Devuelve ese objeto `{...}` como un mapa name -> value.
 */
export function extraerParametrosBoton(onclick: string): Record<string, string> | null {
  const llamada = onclick.match(/mojarra\.jsfcljs\([^,]+,\s*(\{[^}]*\})/);
  if (!llamada) return null;

  const objeto = llamada[1];
  const params: Record<string, string> = {};
  // Pares 'clave':'valor' (las comillas pueden venir escapadas como \').
  const regex = /\\?'([^'\\]+)\\?'\s*:\s*\\?'([^'\\]*)\\?'/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(objeto)) !== null) {
    params[m[1]] = m[2];
  }
  return Object.keys(params).length ? params : null;
}
