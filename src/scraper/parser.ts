import * as cheerio from 'cheerio';

/**
 * Referencia a un PDF asociado a un documento. En este sitio la descarga es un
 * enlace directo a un servlet: /jurisprudenciaweb/ServletDescarga?uuid=<UUID>.
 */
export interface RefPdf {
  tipo: 'href';
  href: string;
}

/** Un documento (resolucion) extraido de la pagina de resultados. */
export interface Documento {
  /** Id legible: numero de expediente si existe, si no el uuid. */
  id: string;
  /** Identificador unico del documento en el sistema (clave del PDF). */
  uuid: string;
  pagina: number;
  /** Metadatos de la resolucion. */
  campos: {
    nroExpediente?: string;
    recurso?: string;
    pretensiones?: string;
    tipoResolucion?: string;
    fechaResolucion?: string;
    sala?: string;
    palabrasClave?: string;
    sumilla?: string;
  };
  /** Como descargar el PDF. */
  pdf?: RefPdf;
}

/**
 * Claves de los metadatos tal como vienen, en orden, dentro del parametro
 * `parameters` del onclick de cada resolucion. El orden importa: se usa para
 * delimitar cada valor (asi soportamos valores con comas, comillas, etc.).
 */
const CLAVES_META = [
  'uuid',
  'recurso',
  'nroexp',
  'palabras',
  'pretensiones',
  'normaDI',
  'tipoResolucion',
  'fechaResolucion',
  'sala',
  'sumilla',
] as const;

/**
 * Extrae los documentos de una pagina de resultados.
 *
 * Cada resolucion aparece de dos formas complementarias en el HTML:
 *  - un enlace de descarga directo: `ServletDescarga?uuid=<UUID>`,
 *  - un enlace "ver" cuyo onclick (RichFaces.ajax) lleva TODOS los metadatos
 *    (uuid, expediente, sala, fecha, sumilla, etc.).
 *
 * Cruzamos ambos por el uuid: el enlace nos da como bajar el PDF y el onclick
 * nos da la informacion. Funciona igual con el HTML completo (pagina 1) que con
 * el fragmento que llega por AJAX (paginas siguientes).
 */
export function parsearResultados(html: string, pagina: number): Documento[] {
  const $ = cheerio.load(html);

  // 1) Metadatos por uuid, leidos de los onclick.
  const metaPorUuid = new Map<string, Documento['campos']>();
  $('[onclick]').each((_, el) => {
    const onclick = $(el).attr('onclick') ?? '';
    if (!onclick.includes('parameters') || !onclick.includes('uuid')) return;
    const meta = extraerMetadatos(onclick);
    if (meta?.uuid) metaPorUuid.set(meta.uuid, meta.campos);
  });

  // 2) Enlaces de descarga (uno por documento).
  const documentos: Documento[] = [];
  const vistos = new Set<string>();

  $('a[href*="ServletDescarga"]').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    const uuid = href.match(/uuid=([0-9a-fA-F-]+)/)?.[1];
    if (!uuid || vistos.has(uuid)) return;
    vistos.add(uuid);

    const campos = metaPorUuid.get(uuid) ?? {};
    documentos.push({
      id: campos.nroExpediente || uuid,
      uuid,
      pagina,
      campos,
      pdf: { tipo: 'href', href },
    });
  });

  // 3) Por si hubiera resoluciones con metadatos pero sin enlace de descarga.
  for (const [uuid, campos] of metaPorUuid) {
    if (vistos.has(uuid)) continue;
    vistos.add(uuid);
    documentos.push({ id: campos.nroExpediente || uuid, uuid, pagina, campos });
  }

  return documentos;
}

/**
 * Detecta el total de paginas a partir del total de resultados que muestra el
 * sitio (ej: "de 664879"). Devuelve null si no logra calcularlo.
 */
export function detectarTotalPaginas(html: string, porPagina: number): number | null {
  const texto = cheerio.load(html).root().text();
  const numeros: number[] = [];
  for (const m of texto.matchAll(/de\s+([\d,\.]+)/gi)) {
    const n = Number(m[1].replace(/[,\.]/g, ''));
    if (Number.isFinite(n)) numeros.push(n);
  }
  for (const m of texto.matchAll(/([\d,\.]+)\s+resultados?/gi)) {
    const n = Number(m[1].replace(/[,\.]/g, ''));
    if (Number.isFinite(n)) numeros.push(n);
  }
  const total = numeros.length ? Math.max(...numeros) : 0;
  return total > 0 ? Math.ceil(total / porPagina) : null;
}

/**
 * Lee el objeto `parameters` del onclick de una resolucion y devuelve sus
 * metadatos ya limpios. Los valores vienen escapados (comillas como \" y
 * caracteres como - para el guion), asi que hay que desescaparlos.
 */
function extraerMetadatos(
  onclick: string,
): { uuid: string; campos: Documento['campos'] } | null {
  // Normalizamos las comillas escapadas: \" -> "
  const s = onclick.replace(/\\"/g, '"');

  // Posicion de cada clave presente, para delimitar los valores entre claves.
  const marcas = CLAVES_META.map((clave) => ({
    clave,
    marcador: `"${clave}":"`,
    pos: s.indexOf(`"${clave}":"`),
  }))
    .filter((m) => m.pos >= 0)
    .sort((a, b) => a.pos - b.pos);

  if (marcas.length === 0) return null;

  const valores: Record<string, string> = {};
  for (let i = 0; i < marcas.length; i++) {
    const actual = marcas[i];
    const siguiente = marcas[i + 1];
    const inicio = actual.pos + actual.marcador.length;
    const fin = siguiente ? siguiente.pos : (s.indexOf('"}', inicio) >= 0 ? s.indexOf('"}', inicio) : s.length);
    let bruto = s.substring(inicio, fin);
    // Quitamos el cierre del valor: comilla + posible coma/espacios.
    bruto = bruto.replace(/"[\s,]*$/, '').replace(/[\s,]*$/, '');
    valores[actual.clave] = desescapar(bruto);
  }

  if (!valores['uuid']) return null;

  return {
    uuid: valores['uuid'],
    campos: {
      nroExpediente: valores['nroexp'] || undefined,
      recurso: valores['recurso'] || undefined,
      pretensiones: valores['pretensiones'] || undefined,
      tipoResolucion: valores['tipoResolucion'] || undefined,
      fechaResolucion: valores['fechaResolucion'] || undefined,
      sala: valores['sala'] || undefined,
      palabrasClave: valores['palabras'] || undefined,
      sumilla: valores['sumilla'] || undefined,
    },
  };
}

/**
 * Desescapa los valores. Vienen con escapes anidados del lado del servidor, asi
 * que un mismo caracter puede llevar uno o varios backslashes por delante
 * (ej: el guion del uuid llega como `\\u002D`). Toleramos backslashes repetidos.
 */
function desescapar(v: string): string {
  return v
    .replace(/\\+u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\+\//g, '/')
    .replace(/\\+n/g, ' ')
    .replace(/\\+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
