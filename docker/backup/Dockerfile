# Backups of the production stack (ADR 0015): restic, and the pg_dump of the server's version,
# hence the same tag as docker/postgres.
FROM restic/restic:0.19.1 AS restic

FROM postgres:18.6
# Certificates for HTTPS repositories, curl for BACKUP_PING_URL, ssh for SFTP repositories.
RUN apt-get update \
  && apt-get install --yes --no-install-recommends ca-certificates curl openssh-client \
  && rm -rf /var/lib/apt/lists/*
COPY --from=restic /usr/bin/restic /usr/local/bin/restic
COPY --chmod=755 bin/ /usr/local/bin/
ENTRYPOINT []
# Not the SIGINT of the postgres image, which the schedule script would wait out.
STOPSIGNAL SIGTERM
CMD ["schedule"]
