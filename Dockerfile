FROM golang:1.23-bookworm AS rmapi-build
RUN git clone --depth 1 https://github.com/ddvk/rmapi /src && cd /src && go build -o /rmapi .

FROM oven/bun:1-debian
RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 python3-pip fonts-noto-cjk fonts-dejavu-core ca-certificates curl \
      libpango-1.0-0 libpangoft2-1.0-0 libharfbuzz-subset0 \
    && pip3 install --break-system-packages --no-cache-dir weasyprint segno pillow trafilatura \
    && rm -rf /var/lib/apt/lists/*
COPY --from=rmapi-build /rmapi /usr/local/bin/rmapi
WORKDIR /app
COPY package.json ./
RUN bun install --production
COPY src ./src
COPY renderer ./renderer
COPY config ./config
ENV DATA_DIR=/data PORT=8787 TZ=Asia/Tokyo
VOLUME ["/data"]
EXPOSE 8787
HEALTHCHECK --interval=60s --timeout=10s CMD curl -fs http://localhost:8787/health || exit 1
CMD ["bun", "run", "src/app.ts"]
