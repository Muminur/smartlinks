#!/bin/sh
# Runs nginx with the site that matches the certificate on disk.
#
#   site.sh start    Command of the nginx container. Enables sites/https.conf if
#                    the Let's Encrypt certificate exists and sites/http.conf
#                    otherwise, so nginx also starts before the first
#                    certificate has been issued. Then runs nginx in the
#                    foreground and keeps checking the certificate.
#   site.sh reload   Chooses the site again and reloads the running nginx. The
#                    check calls it when a certificate appears or is renewed;
#                    "make ssl-init" calls it to switch to HTTPS at once.
#
# Run it as "sh site.sh ...": the file needs no executable bit.

set -eu

SITES_DIR=${SITES_DIR:-/etc/nginx/app/sites}
# The one file that nginx.conf includes
ENABLED_SITE=${ENABLED_SITE:-/etc/nginx/enabled/site.conf}
# Where certbot stores the certificate: the same directory as ssl_certificate in
# sites/https.conf, named after CERT_NAME in docker/certbot/certbot.sh
CERT_DIR=${CERT_DIR:-/etc/letsencrypt/live/shortlinks}
# Checksum of the certificate that the running nginx has loaded
LOADED_CERT=${LOADED_CERT:-/tmp/site-loaded-certificate}
# Seconds between two looks at the certificate
CERT_CHECK_INTERVAL=${CERT_CHECK_INTERVAL:-300}

log() {
    echo "site.sh: $*"
}

has_certificate() {
    [ -s "$CERT_DIR/fullchain.pem" ] && [ -s "$CERT_DIR/privkey.pem" ]
}

# Changes with every certificate that certbot installs; empty without one
certificate_id() {
    if has_certificate; then
        cksum < "$CERT_DIR/fullchain.pem"
    fi
}

wanted_site() {
    if has_certificate; then
        echo https
    else
        echo http
    fi
}

enable_site() {
    mkdir -p "$(dirname "$ENABLED_SITE")"
    ln -sfn "$SITES_DIR/$1.conf" "$ENABLED_SITE"
}

# Prints the site that is enabled now: https, http or nothing
enabled_site() {
    for name in https http; do
        if cmp -s "$ENABLED_SITE" "$SITES_DIR/$name.conf"; then
            echo "$name"
            return 0
        fi
    done
}

describe() {
    if [ "$1" = https ]; then
        echo "HTTPS with the certificate in $CERT_DIR"
    else
        echo "plain HTTP: there is no certificate in $CERT_DIR yet"
    fi
}

start() {
    site=$(wanted_site)
    enable_site "$site"
    if [ "$site" = https ] && ! nginx -t -q; then
        # A certificate that nginx cannot load must not keep the container down:
        # port 80 has to answer the challenge that replaces it. Nothing is
        # recorded as loaded, so the check below tries HTTPS again.
        log "nginx does not start with the HTTPS site (see the error above)"
        log "serving plain HTTP and trying again every $CERT_CHECK_INTERVAL seconds"
        enable_site http
        rm -f "$LOADED_CERT"
    else
        certificate_id > "$LOADED_CERT"
        log "serving $(describe "$site")"
    fi

    watch_certificate &
    # Replaces this shell, so that nginx receives the container's stop signal
    exec nginx -g 'daemon off;'
}

# Every step is checked by hand: "set -e" does not apply while the check below
# calls this function as "reload || true"
reload() {
    site=$(wanted_site)
    id=$(certificate_id)
    previous=$(enabled_site)
    enable_site "$site" || return 1
    if ! nginx -t -q; then
        # Back to the site nginx is running, so that the link never names one
        # that a later reload would fail on
        [ -z "$previous" ] || enable_site "$previous"
        log "nginx rejects the new configuration (see the error above) and keeps running with its current one"
        return 1
    fi
    nginx -s reload || return 1
    echo "$id" > "$LOADED_CERT"
    log "reloaded, now serving $(describe "$site")"
}

# Reloads nginx when the certificate on disk is not the one it has loaded: after
# the first issue, after each renewal by the certbot container, and after a
# reload that failed
watch_certificate() {
    while sleep "$CERT_CHECK_INTERVAL"; do
        if [ "$(certificate_id)" != "$(cat "$LOADED_CERT" 2>/dev/null)" ]; then
            reload || true
        fi
    done
    log "the certificate check has stopped: CERT_CHECK_INTERVAL=$CERT_CHECK_INTERVAL is not a number of seconds"
}

case "${1:-}" in
    start) start ;;
    reload) reload ;;
    *)
        echo "usage: site.sh start|reload" >&2
        exit 64
        ;;
esac
