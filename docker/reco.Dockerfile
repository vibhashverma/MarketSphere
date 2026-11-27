FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /srv
COPY apps/recommendation/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY apps/recommendation/app ./app
RUN useradd --uid 10001 --no-create-home app
USER app
EXPOSE 8410
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=5 CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8410/healthz', timeout=2).status==200 else 1)"
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8410", "--no-server-header"]
