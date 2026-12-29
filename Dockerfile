FROM node:22-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive
ENV ENGINE_DIR=/opt/luraph-engine
ENV WINEPREFIX=/tmp/sttar-wine
ENV WINEDEBUG=-all
ENV PYTHON_BIN=python3

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates git python3 wine wine64 \
    && rm -rf /var/lib/apt/lists/*

RUN git init /opt/luraph-engine \
    && git -C /opt/luraph-engine remote add origin https://github.com/caomod2077/Deobfuscator-Luraph-V15.git \
    && git -C /opt/luraph-engine fetch --depth 1 origin d941f25ccc8c6d0cd519aeaf00433dbba96c554b \
    && git -C /opt/luraph-engine checkout --detach FETCH_HEAD \
    && WINE_BIN="$(command -v wine || command -v wine64 || printf /usr/lib/wine/wine64)" \
    && printf '#!/bin/sh\nexport WINEDEBUG=-all\nexec "%s" /opt/luraph-engine/bin/luau.exe "$@"\n' "$WINE_BIN" > /opt/luraph-engine/bin/luau \
    && printf '#!/bin/sh\nexport WINEDEBUG=-all\nexec "%s" /opt/luraph-engine/bin/luau-ast.exe "$@"\n' "$WINE_BIN" > /opt/luraph-engine/bin/luau-ast \
    && chmod +x /opt/luraph-engine/bin/luau /opt/luraph-engine/bin/luau-ast

WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY . .

ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000

CMD ["node", "server.js"]
