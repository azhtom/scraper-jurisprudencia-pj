# Imagen para ejecutar el scraper sin instalar Node en la maquina.
FROM node:20-slim

WORKDIR /app

# Instalamos dependencias primero para aprovechar la cache de Docker.
COPY package.json package-lock.json* ./
RUN npm install

# Copiamos el resto del codigo.
COPY tsconfig.json ./
COPY src ./src

# Los PDFs y el JSON se escriben aca (se monta como volumen en compose).
RUN mkdir -p salida

# Por defecto corre el scraper. Se le pueden pasar argumentos, por ejemplo:
#   docker run --rm scraper-jurisprudencia --anio=2024 --max-paginas=2
ENTRYPOINT ["npm", "run", "scrape", "--"]
CMD []
