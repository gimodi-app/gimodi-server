# trixie: the prebuilt mediasoup worker (3.32+) needs a newer glibc than bookworm provides.
FROM node:24-trixie-slim

RUN apt-get update && \
    apt-get install -y --no-install-recommends python3 python3-pip make g++ && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm install --omit=dev && \
    apt-get purge -y python3 python3-pip make g++ && \
    apt-get autoremove -y && \
    rm -rf /var/lib/apt/lists/*

COPY src/ src/

CMD ["node", "src/index.js"]
