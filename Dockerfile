# syntax=docker/dockerfile:1
FROM python:3.12-slim AS api
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    NLTK_DATA=/usr/local/share/nltk_data \
    NOVEL_ASSET_AI=0 \
    NOVEL_EMBEDDINGS=0
WORKDIR /srv/novel
COPY requirements.txt ./
COPY app/v4/requirements.txt app/v4/requirements.txt
RUN pip install --no-cache-dir -r requirements.txt \
    && python -m spacy download en_core_web_sm \
    && python -m nltk.downloader -d /usr/local/share/nltk_data wordnet
COPY app app
COPY pipeline pipeline
COPY studio studio
COPY assets assets
COPY web/assets web/assets
COPY web/public web/public
COPY web/catalog.json web/story.schema.json web/
RUN groupadd --gid 10001 novel \
    && useradd -m --uid 10001 --gid 10001 novel \
    && mkdir -p /srv/private/work \
    && chown -R novel:novel /srv/private
USER novel
EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--forwarded-allow-ips=*"]

FROM node:22-alpine AS web-build
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/assets assets
COPY web/public public
COPY web/src src
COPY web/catalog.json web/story.schema.json web/index.html web/tsconfig.json web/vite.config.ts ./
RUN npm run build

FROM nginx:alpine AS web
COPY --from=web-build /src/web/dist /usr/share/nginx/html
COPY <<'NGINX' /etc/nginx/conf.d/default.conf
server {
    listen 8080;
    root /usr/share/nginx/html;
    client_max_body_size 16m;

    location /api/ {
        proxy_pass http://api:8000;
        proxy_set_header Host $http_host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $http_x_forwarded_proto;
    }

    location / {
        try_files $uri $uri/ /index.html;
    }
}
NGINX
EXPOSE 8080
