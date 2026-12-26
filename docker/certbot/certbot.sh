#!/bin/sh
# Entry point of the certbot container in docker-compose.prod.yml.
#
#   certbot.sh renew-loop   Default. Renews the certificate when it is due,
#                           looking twice a day for as long as the container runs.
#   certbot.sh test         Rehearses "issue" against the Let's Encrypt staging
#                           server. Saves nothing and does not count against the
#                           limits of the real server, so run it first.
#   certbot.sh issue        Requests the certificate for DOMAIN and
#                           CERT_EXTRA_DOMAINS. Safe to repeat: an existing
#                           certificate is kept unless the names have changed.
#   certbot.sh renew        Renews once, now, if the certificate is due. More
#                           arguments go to certbot, for example --force-renewal.
#   certbot.sh status       Shows the certificate, its names and its expiry date.
#
# Every request is answered over HTTP: certbot puts a file into WEBROOT and
# nginx serves it on port 80 of each name. nginx finds a new certificate by
# itself (docker/nginx/site.sh).
#
# Run it as "sh certbot.sh ...": the file needs no executable bit.

set -eu

# The certbot_data volume, which nginx serves /.well-known/acme-challenge/ from
# (docker/nginx/includes/acme-challenge.conf)
WEBROOT=/var/www/certbot
# The certificate is stored under this name, not under the domain's, so that
# nginx finds it at /etc/letsencrypt/live/shortlinks/ whatever DOMAIN is
# (docker/nginx/sites/https.conf and CERT_DIR in docker/nginx/site.sh)
CERT_NAME=shortlinks
# Seconds between two renewal attempts: 12 hours
RENEW_INTERVAL=43200

fail() {
    echo "certbot.sh: $*" >&2
    exit 1
}

# Stops unless $2 is a host name that Let's Encrypt can issue for; $1 names the variable
check_host() {
    case "$2" in
        *://* | */* | *:* | *@*)
            fail "$1 must be a bare host name such as links.example.com, without https://, port or path, but it contains \"$2\"" ;;
        *[!A-Za-z0-9.-]* | .* | *. | -* | *..*)
            fail "$1 contains \"$2\", which is not a host name" ;;
        localhost | *.localhost | *.local | *.test | *.invalid | *.example | \
        example.com | example.net | example.org | *.example.com | *.example.net | *.example.org)
            fail "$1 contains \"$2\", which is a name reserved for examples and tests: use a domain you own" ;;
        *.*) ;;
        *)
            fail "$1 contains \"$2\", which is not a full domain name" ;;
    esac
}

check_email() {
    case "$1" in
        *' '* | *@*@*)
            fail "LETSENCRYPT_EMAIL must be one email address, but it is \"$1\"" ;;
        *@example.com | *@example.net | *@example.org)
            fail "LETSENCRYPT_EMAIL is \"$1\", an example address that Let's Encrypt refuses: use your own" ;;
        ?*@?*.?*) ;;
        *)
            fail "LETSENCRYPT_EMAIL must be an email address, but it is \"$1\"" ;;
    esac
}

# Runs "certbot certonly" for DOMAIN and CERT_EXTRA_DOMAINS; arguments are added to it
request() {
    domain=${DOMAIN:-}
    email=${LETSENCRYPT_EMAIL:-}
    [ -n "$domain" ] ||
        fail "DOMAIN is not set. Set it in .env to the host name of the site, for example DOMAIN=links.example.com"
    [ -n "$email" ] ||
        fail "LETSENCRYPT_EMAIL is not set. Set it in .env: the Let's Encrypt account is registered with it"
    check_host DOMAIN "$domain"
    check_email "$email"

    set -- "$@" -d "$domain"
    # CERT_EXTRA_DOMAINS is a list separated by commas or spaces. "set -f" stops
    # the shell from expanding * while the list is split.
    set -f
    old_ifs=$IFS
    IFS=', '
    for name in ${CERT_EXTRA_DOMAINS:-}; do
        check_host CERT_EXTRA_DOMAINS "$name"
        set -- "$@" -d "$name"
    done
    IFS=$old_ifs
    set +f

    # --cert-name with --renew-with-new-domains: a changed list of names replaces
    # the certificate in place instead of creating a second one.
    # --keep-until-expiring: an unchanged list keeps the certificate.
    # --agree-tos accepts the Let's Encrypt Subscriber Agreement.
    certbot certonly \
        --non-interactive --agree-tos --no-eff-email \
        --email "$email" \
        --webroot --webroot-path "$WEBROOT" \
        --cert-name "$CERT_NAME" \
        --keep-until-expiring --renew-with-new-domains \
        "$@"
}

renew_loop() {
    # "wait" returns as soon as the container is told to stop; a plain sleep
    # would hold the stop back until Docker kills the container
    trap 'exit 0' TERM INT
    while :; do
        certbot renew || echo "certbot.sh: renewal failed; trying again in 12 hours" >&2
        sleep "$RENEW_INTERVAL" &
        wait $!
    done
}

action=${1:-renew-loop}
[ $# -eq 0 ] || shift

case "$action" in
    renew-loop)
        renew_loop
        ;;
    test)
        request --dry-run "$@"
        echo "certbot.sh: the rehearsal succeeded. Request the real certificate with: issue"
        ;;
    issue)
        request "$@"
        echo "certbot.sh: the certificate is in /etc/letsencrypt/live/$CERT_NAME/"
        echo "certbot.sh: nginx switches to it within a few minutes, or at once when"
        echo "certbot.sh: \"sh /etc/nginx/app/site.sh reload\" runs in the nginx container"
        ;;
    renew)
        certbot renew "$@"
        ;;
    status)
        certbot certificates "$@"
        ;;
    *)
        echo "usage: certbot.sh renew-loop|test|issue|renew|status" >&2
        exit 64
        ;;
esac
