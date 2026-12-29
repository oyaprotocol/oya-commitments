FROM node:24.21.0-bookworm-slim@sha256:2fe369e969550cde8e867afc3fe370b260140cab4a23d467074295b42163d553

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
    && rm -rf /root/.npm

COPY src/ ./src/
COPY peers/testnet-directory.json ./peers/testnet-directory.json
# Let the non-root runtime read the code even when the checkout used umask 077.
RUN chmod -R u=rwX,go=rX package.json package-lock.json src peers

USER node
ENTRYPOINT ["node", "src/main.mjs"]
CMD ["/config/node.json", "/run/secrets/node.env"]
