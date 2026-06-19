import * as fs from 'fs';
import * as path from 'path';
import { HttpClient, ErrorReintentosAgotados } from '../http/client';
import { config } from '../config';
import { log } from '../util/logger';
import { Documento } from './parser';

/** Resultado de intentar descargar un PDF. */
export interface ResultadoDescarga {
  ok: boolean;
  ruta?: string;
  motivo?: string;
}

/**
 * Descarga el PDF de un documento. Los reintentos con backoff ante errores 429
 * los maneja el cliente HTTP; aca decidimos como pedir el archivo (enlace
 * directo o accion JSF), validamos que sea realmente un PDF y lo guardamos con
 * un nombre descriptivo.
 */
export class DescargadorPdf {
  private readonly carpeta: string;

  constructor(private readonly http: HttpClient) {
    this.carpeta = path.join(config.salida.raiz, config.salida.pdfs);
    fs.mkdirSync(this.carpeta, { recursive: true });
  }

  async descargar(doc: Documento): Promise<ResultadoDescarga> {
    if (!doc.pdf) {
      return { ok: false, motivo: 'El documento no tiene un PDF asociado' };
    }

    const nombre = this.nombreArchivo(doc);
    const destino = path.join(this.carpeta, nombre);

    // Si ya existe, no lo volvemos a bajar (permite reanudar sin repetir).
    if (fs.existsSync(destino) && fs.statSync(destino).size > 0) {
      log.debug(`Ya existe, se omite: ${nombre}`);
      return { ok: true, ruta: destino };
    }

    try {
      const datos = await this.obtenerBytes(doc);
      if (!datos) return { ok: false, motivo: 'Respuesta vacia' };

      if (!this.pareceePdf(datos)) {
        return { ok: false, motivo: 'La respuesta no parece un PDF' };
      }

      fs.writeFileSync(destino, datos);
      log.ok(`PDF guardado: ${nombre} (${(datos.length / 1024).toFixed(0)} KB)`);
      return { ok: true, ruta: destino };
    } catch (err) {
      if (err instanceof ErrorReintentosAgotados) {
        return { ok: false, motivo: err.message };
      }
      return { ok: false, motivo: err instanceof Error ? err.message : String(err) };
    }
  }

  /** Pide los bytes del PDF (GET directo al servlet de descarga). */
  private async obtenerBytes(doc: Documento): Promise<Buffer | null> {
    const ref = doc.pdf!;
    const res = await this.http.getBinary(
      this.normalizarUrl(ref.href),
      config.paginaResultado,
    );
    return res.status === 200 ? Buffer.from(res.data) : null;
  }

  /** Pasa una URL relativa de la app a una ruta utilizable por el cliente. */
  private normalizarUrl(href: string): string {
    if (/^https?:\/\//i.test(href)) return href;
    if (href.startsWith('/')) return href.replace(/^\/jurisprudenciaweb/, '');
    // Enlaces relativos a /faces/page/
    return `/faces/page/${href.replace(/^\.?\//, '')}`;
  }

  /** Un PDF valido empieza por "%PDF". */
  private pareceePdf(datos: Buffer): boolean {
    return datos.length > 4 && datos.subarray(0, 5).toString('latin1').startsWith('%PDF');
  }

  /**
   * Nombre de archivo descriptivo y seguro. Combina expediente, tipo de recurso
   * y uuid para que sea legible y unico. Ej: "024827-2025_Apelacion_9330e8b2.pdf"
   */
  private nombreArchivo(doc: Documento): string {
    const partes = [doc.campos.nroExpediente, doc.campos.recurso, doc.uuid.substring(0, 8)]
      .filter(Boolean)
      .join('_');
    const base = (partes || doc.id || doc.uuid)
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '') // quita tildes (marcas diacriticas)
      .replace(/[^\w.-]+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_|_$/g, '')
      .substring(0, 120);
    return `${base || 'documento'}.pdf`;
  }
}
