FROM python:3.13-slim

# Prevent .pyc files and flush logs immediately to stdout/stderr.
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

# requirements.txt uses psycopg[binary], so no OS C compiler or libpq-dev is needed.
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Create a dedicated non-root user for running the Django process.
RUN addgroup --system appgroup && adduser --system --ingroup appgroup appuser

COPY --chown=appuser:appgroup . .

USER appuser

EXPOSE 8000

# Local development container command only — NOT a production WSGI server.
CMD ["python", "manage.py", "runserver", "0.0.0.0:8000", "--noreload"]
