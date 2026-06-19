# Scraper de Jurisprudencia Nacional Sistematizada

Scraper en **TypeScript** que recorre el buscador de la
[Jurisprudencia Nacional Sistematizada](https://jurisprudencia.pj.gob.pe/jurisprudenciaweb/faces/page/resultado.xhtml)
del Poder Judicial del Perú, extrae la información de cada resolución, descarga
los PDFs asociados y maneja los errores de _rate limiting_ (HTTP 429) con
reintentos y _backoff_ exponencial.

Solo usa peticiones HTTP (`axios`) y parsing de HTML (`cheerio`). **No** usa
ningún navegador automatizado (sin Puppeteer, Playwright ni Selenium).

---

## ¿Cómo funciona el sitio?

El portal es una aplicación **JSF (Mojarra + RichFaces)**, así que el scraping
no es un simple GET. El flujo que sigue el scraper:

1. **Sesión y estado.** Se abre `inicio.xhtml` para obtener la cookie
   `JSESSIONID`, el `javax.faces.ViewState` y los parámetros que genera el botón
   "Buscar" (`mojarra.jsfcljs(...)`). Todo eso se descubre leyendo el HTML, no
   se fija a mano, porque JSF lo regenera en cada despliegue.
2. **Búsqueda.** Se envía un POST a `inicio.xhtml` con todo el formulario. El
   servidor responde con un **302 hacia `resultado.xhtml`** (apuntando a `http://`,
   que hay que forzar a `https`). El redirect no se sigue en la misma petición:
   se deja que la cookie de sesión se asiente y luego se pide `resultado.xhtml`
   aparte, que ya trae la primera página de resultados.
   - Detalle: la app espera recibir incluso las casillas (checkbox) sin marcar,
     con valor vacío. Si no se envían, la búsqueda vuelve sin resultados.
3. **Datos de cada resolución.** Toda la información (expediente, recurso, sala,
   fecha, tipo, sumilla, etc.) viene embebida en el `onclick` de cada resultado,
   junto con un `uuid` que identifica al documento.
4. **Paginación.** Las páginas siguientes se piden con la petición AJAX del
   `dataScroller` de RichFaces (`formBuscador:data1:page=N`), que devuelve un
   `partial-response` XML del que se extrae el HTML y el nuevo `ViewState`.
5. **PDFs.** Cada documento se descarga con un GET directo a
   `ServletDescarga?uuid=<UUID>`. El scraper valida que la respuesta sea
   realmente un PDF (`%PDF`) y la guarda con un nombre descriptivo.

> Hay ~664,000 resoluciones (más de 66,000 páginas). Usa `--max-paginas` para
> acotar; el scraper puede llegar a todas si se deja corriendo.

---

## Requisitos

- Node.js 20+ y npm, **o**
- Docker (no hace falta instalar Node).

> El sitio del Poder Judicial puede requerir conexión desde Perú. Hay un sitio
> alternativo de pruebas (OEFA) que no necesita VPN; ver _Configuración_.

---

## Instalación (local)

```bash
npm install
```

## Uso

```bash
# Búsqueda por defecto (Corte Suprema), descargando PDFs:
npm run scrape

# Limitar a las primeras páginas (recomendado para probar):
npm run scrape -- --max-paginas=2

# Filtrar por año y especialidad, sin descargar PDFs:
npm run scrape -- --anio=2024 --especialidad=1 --sin-pdf

# Búsqueda de texto libre:
npm run scrape -- --texto="prescripción"

# Reintentar solo las descargas que habían fallado:
npm run retry-fallidos
```

### Argumentos

| Argumento         | Descripción                                         | Por defecto |
| ----------------- | --------------------------------------------------- | ----------- |
| `--corte`         | `1` Corte Suprema, `2` Corte Superior               | `1`         |
| `--anio`          | Año de la resolución (vacío = todos)                | todos       |
| `--especialidad`  | Id de especialidad (`0` = todas)                    | todas       |
| `--distrito`      | Id de distrito judicial                             | todos       |
| `--sala`          | Id de sala                                          | todas       |
| `--texto`         | Búsqueda de texto libre en el contenido             | —           |
| `--max-paginas`   | Máximo de páginas a recorrer (`0` = todas)          | `0`         |
| `--sin-pdf`       | Solo extrae metadatos, no descarga PDFs             | descarga    |
| `--solo-reintentos` | Solo reintenta descargas fallidas registradas     | —           |
| `--dump`          | Vuelca el HTML crudo de cada página (calibración)   | —           |

### Variables de entorno

| Variable      | Descripción                              | Por defecto |
| ------------- | ---------------------------------------- | ----------- |
| `DELAY_MS`    | Pausa entre peticiones (ms)              | `1200`      |
| `MAX_INTENTOS`| Reintentos por petición                  | `5`         |
| `TIMEOUT_MS`  | Timeout por petición (ms)                | `45000`     |
| `BASE_URL`    | URL base del sitio (para el alternativo) | sitio PJ    |
| `DEBUG`       | `1` muestra logs detallados y vuelca HTML| —           |

---

## Ejecutar con Docker

```bash
# Construir la imagen:
docker build -t scraper-jurisprudencia .

# Ejecutar (la salida queda en ./salida):
docker run --rm -v "$PWD/salida:/app/salida" scraper-jurisprudencia --max-paginas=2

# Con filtros:
docker run --rm -v "$PWD/salida:/app/salida" scraper-jurisprudencia --anio=2024 --sin-pdf
```

## Ejecutar con Docker Compose

```bash
# Corre con los argumentos definidos en docker-compose.yml:
docker compose up --build

# O con argumentos propios:
docker compose run --rm scraper --anio=2024 --max-paginas=3
```

Los PDFs y el JSON aparecen en la carpeta `./salida` de tu máquina.

## Dev Container (VS Code)

El repo incluye `.devcontainer/devcontainer.json`. En VS Code:

1. Instala la extensión **Dev Containers**.
2. Abre la carpeta y elige **"Reopen in Container"**.
3. El contenedor instala las dependencias solo (`npm install`).
4. Ejecuta `npm run scrape -- --max-paginas=2` en la terminal integrada.

---

## Manejo de errores 429

El cliente HTTP detecta los `429 Too Many Requests` (y los `5xx`) y reintenta:

- **Backoff exponencial** con _jitter_: la espera crece en cada intento
  (`baseMs * factor^intento`, topada en `BACKOFF_MAX_MS`).
- Respeta la cabecera **`Retry-After`** si el servidor la envía.
- Tras agotar los reintentos, el documento se **registra como fallido** en
  `salida/descargas-fallidas.json` y el scraper **continúa con el siguiente**.
- Esos fallidos se reintentan luego con `npm run retry-fallidos`.

Además hay una **pausa de cortesía** entre peticiones (`DELAY_MS`) para no
saturar el servidor.

---

## Salida

```
salida/
├── documentos.json          # metadatos de todas las resoluciones extraídas
├── descargas-fallidas.json  # PDFs que fallaron (para reintentar)
└── pdfs/                     # PDFs descargados, con nombre descriptivo
```

El `documentos.json` se guarda página por página, así que si el proceso se
corta no se pierde lo ya extraído.

---

## Estructura del proyecto

```
src/
├── index.ts              # orquestación y argumentos de línea de comandos
├── config.ts             # configuración central (URLs, tiempos, reintentos)
├── http/
│   └── client.ts         # cliente HTTP: cookies, pausas y reintentos 429
├── jsf/
│   └── form.ts           # parseo de formularios JSF (ViewState, botones)
├── scraper/
│   ├── search.ts         # sesión y envío de búsquedas paginadas
│   ├── parser.ts         # extracción de documentos y enlaces a PDF
│   ├── pdf.ts            # descarga y validación de PDFs
│   └── failures.ts       # registro persistente de descargas fallidas
└── util/
    ├── logger.ts         # logging con niveles
    └── sleep.ts          # pausas y cálculo de backoff
```

---

## Notas

- Para usar el **sitio alternativo (OEFA)** sin VPN, ajusta `BASE_URL` y los
  selectores de `parser.ts` a esa estructura.
- Los selectores de `parser.ts` están centralizados y comentados: si el HTML de
  resultados cambia, se calibran con `--dump` (vuelca el HTML real a
  `salida/debug/`) y se ajustan en un solo lugar.
- Empieza siempre con `--max-paginas=2` para validar antes de correrlo completo.
