# The init scripts are baked in rather than bind-mounted, so the image works with
# any Docker daemon, including one the client reaches over TCP.
FROM postgres:18.6
# Executable: the entrypoint runs it in a shell of its own, as its first line asks.
COPY --chmod=755 init/ /docker-entrypoint-initdb.d/
