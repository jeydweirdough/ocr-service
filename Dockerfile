# Bishnoi Lens: the shared OCR service for Bishnoi One apps. TrulyFreeOCR (Java, Tesseract) behind a small Node HTTP API.
# CPU-only and offline at run time: everything it needs is in the image.

# ---- 1. Build the TrulyFreeOCR fat jar (pinned commit) ----
# The repo has no gradle-wrapper.jar (its bootstrap downloads Gradle), so the official Gradle image builds it.
FROM gradle:8.5-jdk21 AS engine
ARG TFOCR_COMMIT=679411c428a7956233d71e5c285ff27b5c04c3bb
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
RUN git clone https://github.com/msmarkgu/TrulyFreeOCR.git /src && cd /src && git checkout "$TFOCR_COMMIT"
WORKDIR /src
RUN gradle --no-daemon shadowJar -x test && ls -la build/trulyfreeocr.jar

# ---- 2. Node dependencies ----
FROM node:22-bookworm-slim AS deps
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev || npm install --omit=dev

# ---- 3. Runtime ----
FROM node:22-bookworm-slim
# Tesseract with English and Filipino, poppler for PDF text layers,
# and a font for the searchable PDF text layer.
RUN apt-get update && apt-get install -y --no-install-recommends \
      tesseract-ocr tesseract-ocr-eng tesseract-ocr-fil poppler-utils fonts-dejavu-core tini \
    && rm -rf /var/lib/apt/lists/*
COPY --from=engine /opt/java/openjdk /opt/jdk21
COPY --from=engine /src/build/trulyfreeocr.jar /opt/trulyfreeocr/trulyfreeocr.jar
COPY --from=engine /src/settings.jsonc /opt/trulyfreeocr/settings.jsonc
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
ENV NODE_ENV=production \
    PORT=8080 \
    OCR_DATA_DIR=/data \
    OCR_JAVA=/opt/jdk21/bin/java \
    OCR_JAR=/opt/trulyfreeocr/trulyfreeocr.jar \
    OCR_TESSERACT=/usr/bin/tesseract \
    OCR_TESSDATA=/usr/share/tesseract-ocr/5/tessdata
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "src/server.js"]
