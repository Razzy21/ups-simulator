FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir fastapi "uvicorn>=0.27" jsonschema
COPY . .
ENV UPS_HOST=0.0.0.0 UPS_PORT=8000 UPS_DB_PATH=/app/data/ups.sqlite3
EXPOSE 8000
# Mount a volume here so saved runs and projects survive a container restart.
VOLUME /app/data
# Single process on purpose: live runs are cached in this process's memory.
CMD ["python", "-m", "ups.api.main"]
