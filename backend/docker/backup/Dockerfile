# Imagen del contenedor `backup` de producción.
#
# Las dependencias se hornean aquí para que el contenedor no necesite salida a
# Internet al arrancar: en producción solo está conectado a la red interna `data`.
# `backup-entrypoint.sh` conserva un `apk add` de respaldo para una imagen vieja,
# pero el camino normal es encontrarlas ya instaladas.
FROM alpine:3.23

# `age` cifra las copias (BACKUP_AGE_RECIPIENTS) y `rclone` las sube fuera del servidor
# (BACKUP_RCLONE_REMOTE); los dos, de los repositorios de Alpine.
RUN apk add --no-cache mariadb-client jq age rclone
