/**
 * Utilidades para leer la respuesta "partial-response" de JSF.
 *
 * Cuando se pagina con AJAX (RichFaces), el servidor no devuelve una pagina
 * HTML completa sino un XML con esta forma:
 *
 *   <partial-response>
 *     <changes>
 *       <update id="formBuscador:panel"><![CDATA[ ...html de resultados... ]]></update>
 *       <update id="javax.faces.ViewState"><![CDATA[ nuevo-viewstate ]]></update>
 *     </changes>
 *   </partial-response>
 *
 * Aca extraemos el HTML que viene dentro de los bloques CDATA y el ViewState
 * actualizado (necesario para la siguiente peticion).
 */

export interface RespuestaParcial {
  /** HTML concatenado de todos los bloques <update> de contenido. */
  html: string;
  /** Nuevo ViewState, si vino en la respuesta. */
  viewState?: string;
}

export function parsearRespuestaParcial(xml: string): RespuestaParcial {
  let viewState: string | undefined;
  const partes: string[] = [];

  const regex = /<update id="([^"]+)"><!\[CDATA\[([\s\S]*?)\]\]><\/update>/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(xml)) !== null) {
    const id = m[1];
    const contenido = m[2];
    if (id === 'javax.faces.ViewState') {
      viewState = contenido.trim();
    } else {
      partes.push(contenido);
    }
  }

  return { html: partes.join('\n'), viewState };
}
