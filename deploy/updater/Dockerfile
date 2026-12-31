FROM docker:29.10.2-cli@sha256:cc8dfc3346c62e18fef4a763004e6a4a09edbe23c2796b5a531bc416fea27439 AS docker

FROM debian:bookworm-slim@sha256:734a72b3d6142a71993b4bc580ca01d8ca687f77a2c422d96a961d3376b179bc
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git openssh-client python3 tini tzdata \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -m 1777 /run/iaut-updater
# SSH refuses to run for a user without a name. This one is the installation's owner, as in compose.updater.yaml.
ARG UPDATER_USER=1000:1000
RUN echo "updater:x:$UPDATER_USER::/tmp:/usr/sbin/nologin" >> /etc/passwd
COPY --from=docker /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker /usr/local/libexec/docker/cli-plugins/ /usr/local/libexec/docker/cli-plugins/
COPY known_hosts updater.py update-live.sh /opt/updater/
ENTRYPOINT ["/usr/bin/tini", "--", "python3", "-u", "/opt/updater/updater.py"]
