# Where a Pi's connection ends. It can do nothing else, and doesn't run as root.
FROM alpine:3.22
RUN apk add --no-cache openssh-server && adduser -D -H -s /bin/false box && passwd -u box && mkdir /keys && chown box /keys
COPY sshd_config /etc/ssh/sshd_config
USER box
EXPOSE 2222
HEALTHCHECK --interval=30s --start-period=2s --start-interval=1s CMD nc -z 127.0.0.1 2222
CMD ["sh", "-c", "[ -f /keys/host ] || ssh-keygen -q -t ed25519 -N '' -f /keys/host; exec /usr/sbin/sshd -D -e"]
