FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir fastapi "uvicorn>=0.27" jsonschema
COPY . .
ENV UPS_HOST=0.0.0.0 UPS_PORT=8000
EXPOSE 8000
# Single process on purpose: runs are kept in this process's memory.
CMD ["python", "-m", "ups.api.main"]
