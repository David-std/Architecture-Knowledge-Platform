FROM pgvector/pgvector:pg16
RUN apt-get update \
    && apt-get install -y --no-install-recommends git \
    && rm -rf /var/lib/apt/lists/*
COPY backup.sh restore.sh /usr/local/bin/
CMD ["sh", "/usr/local/bin/backup.sh", "every-day"]
