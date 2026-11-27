# AwaazSetu in one container: the React app is built, then served by the FastAPI backend.

# ---- 1. build the web app ----
FROM node:22-alpine AS web
WORKDIR /web
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

# ---- 2. API + built app ----
FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 PYTHONIOENCODING=utf-8 DATA_DIR=/data PORT=8000
WORKDIR /app/backend
COPY backend/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY backend/ ./
COPY --from=web /web/dist /app/frontend/dist
# First start: fill the map with demo complaints so the officer desk is not empty.
CMD ["sh", "-c", "[ -f \"$DATA_DIR/awaazsetu.db\" ] || python seed.py; exec uvicorn main:app --host 0.0.0.0 --port ${PORT}"]
EXPOSE 8000
