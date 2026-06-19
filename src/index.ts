import * as fs from 'fs';
import * as path from 'path';
import { config } from './config';
import { log } from './util/logger';
import { HttpClient } from './http/client';
import { Buscador, Filtros } from './scraper/search';
import { parsearResultados, detectarTotalPaginas, Documento } from './scraper/parser';
import { DescargadorPdf } from './scraper/pdf';
import { RegistroFallidos } from './scraper/failures';

/** Opciones que se pueden pasar por linea de comandos. */
interface Opciones {
  filtros: Filtros;
  maxPaginas: number; // 0 = sin limite
  descargarPdf: boolean;
  soloReintentos: boolean;
  volcarHtml: boolean;
}

function leerArgumentos(argv: string[]): Opciones {
  const args = new Map<string, string>();
  const flags = new Set<string>();
  for (const a of argv) {
    if (a.startsWith('--')) {
      const [clave, valor] = a.substring(2).split('=');
      if (valor !== undefined) args.set(clave, valor);
      else flags.add(clave);
    }
  }

  return {
    filtros: {
      corte: args.get('corte') ?? '1', // 1 = Corte Suprema por defecto
      anio: args.get('anio'),
      especialidad: args.get('especialidad'),
      distrito: args.get('distrito'),
      sala: args.get('sala'),
      texto: args.get('texto'),
    },
    maxPaginas: Number(args.get('max-paginas') ?? '0') || 0,
    descargarPdf: !flags.has('sin-pdf'),
    soloReintentos: flags.has('solo-reintentos'),
    volcarHtml: flags.has('dump') || process.env.DEBUG === '1',
  };
}

/** Guarda los metadatos extraidos en un JSON. */
function guardarDocumentos(documentos: Documento[]): string {
  const ruta = path.join(config.salida.raiz, config.salida.datosJson);
  fs.mkdirSync(path.dirname(ruta), { recursive: true });
  fs.writeFileSync(ruta, JSON.stringify(documentos, null, 2), 'utf-8');
  return ruta;
}

async function main(): Promise<void> {
  const opc = leerArgumentos(process.argv.slice(2));
  const http = new HttpClient();
  const descargador = new DescargadorPdf(http);
  const fallidos = new RegistroFallidos(
    path.join(config.salida.raiz, config.salida.fallidos),
  );

  // Modo "solo reintentos": no se busca nada, solo se reintentan los PDFs que
  // habian quedado registrados como fallidos.
  if (opc.soloReintentos) {
    await reintentarFallidos(descargador, fallidos);
    return;
  }

  const buscador = new Buscador(http);
  await buscador.iniciarSesion();

  const documentos: Documento[] = [];
  let pagina = 1;
  let totalPaginas: number | null = null;

  // La primera pagina viene del POST de busqueda; las siguientes, por AJAX.
  let html = await buscador.buscar(opc.filtros);

  while (true) {
    if (opc.volcarHtml) volcar(html, pagina);

    if (totalPaginas === null) {
      totalPaginas = detectarTotalPaginas(html, config.resultadosPorPagina);
      if (totalPaginas) log.info(`Paginas totales estimadas: ${totalPaginas}`);
    }

    const docs = parsearResultados(html, pagina);
    if (docs.length === 0) {
      log.info(`La pagina ${pagina} no trajo documentos. Fin de la busqueda.`);
      break;
    }

    log.ok(`Pagina ${pagina}: ${docs.length} documentos.`);
    documentos.push(...docs);

    if (opc.descargarPdf) {
      await descargarPdfsDe(docs, descargador, fallidos);
    }

    // Guardamos el progreso pagina a pagina para no perder nada si se corta.
    guardarDocumentos(documentos);

    const llegamosAlLimite = opc.maxPaginas > 0 && pagina >= opc.maxPaginas;
    const llegamosAlFinal = totalPaginas !== null && pagina >= totalPaginas;
    if (llegamosAlLimite) {
      log.info(`Se alcanzo el limite de ${opc.maxPaginas} paginas.`);
      break;
    }
    if (llegamosAlFinal) {
      log.info('Se llego a la ultima pagina de resultados.');
      break;
    }

    pagina++;
    html = await buscador.paginar(pagina);
  }

  const ruta = guardarDocumentos(documentos);
  log.ok(`Listo. ${documentos.length} documentos guardados en ${ruta}`);
  const pendientes = fallidos.listar().length;
  if (pendientes > 0) {
    log.warn(
      `Quedaron ${pendientes} descargas fallidas. ` +
        `Reintentalas con: npm run retry-fallidos`,
    );
  }
}

/** Descarga los PDFs de una pagina, registrando los que fallen. */
async function descargarPdfsDe(
  docs: Documento[],
  descargador: DescargadorPdf,
  fallidos: RegistroFallidos,
): Promise<void> {
  for (const doc of docs) {
    if (!doc.pdf) {
      log.debug(`Sin PDF: ${doc.id}`);
      continue;
    }
    const r = await descargador.descargar(doc);
    if (r.ok) {
      fallidos.resolver(doc.id);
    } else {
      log.error(`No se pudo descargar ${doc.id}: ${r.motivo}`);
      fallidos.registrar({
        id: doc.id,
        uuid: doc.uuid,
        pagina: doc.pagina,
        motivo: r.motivo ?? 'desconocido',
        pdf: doc.pdf,
        fecha: new Date().toISOString(),
      });
    }
  }
}

/** Reintenta unicamente los PDFs que estaban en el registro de fallidos. */
async function reintentarFallidos(
  descargador: DescargadorPdf,
  fallidos: RegistroFallidos,
): Promise<void> {
  const lista = fallidos.listar();
  if (lista.length === 0) {
    log.info('No hay descargas fallidas pendientes.');
    return;
  }
  log.info(`Reintentando ${lista.length} descargas fallidas...`);
  for (const item of lista) {
    const doc: Documento = {
      id: item.id,
      uuid: item.uuid,
      pagina: item.pagina,
      campos: {},
      pdf: item.pdf as Documento['pdf'],
    };
    const r = await descargador.descargar(doc);
    if (r.ok) {
      fallidos.resolver(item.id);
      log.ok(`Recuperado: ${item.id}`);
    } else {
      log.error(`Sigue fallando ${item.id}: ${r.motivo}`);
    }
  }
  const pendientes = fallidos.listar().length;
  log.info(`Reintentos terminados. Pendientes: ${pendientes}`);
}

/** Vuelca el HTML crudo de una pagina para calibrar los selectores. */
function volcar(html: string, pagina: number): void {
  const dir = path.join(config.salida.raiz, 'debug');
  fs.mkdirSync(dir, { recursive: true });
  const ruta = path.join(dir, `resultado-pagina-${pagina}.html`);
  fs.writeFileSync(ruta, html, 'utf-8');
  log.debug(`HTML volcado en ${ruta}`);
}

main().catch((err) => {
  log.error(err instanceof Error ? err.stack ?? err.message : String(err));
  process.exit(1);
});
