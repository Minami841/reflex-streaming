#!/usr/bin/env bash
set -euo pipefail

readonly repository_owner="Minami841"
readonly repository_name="reflex-streaming"
readonly repository_api="https://api.github.com/repos/${repository_owner}/${repository_name}"
readonly repository_raw="https://raw.githubusercontent.com/${repository_owner}/${repository_name}"

fail() {
    printf 'Reflex installer: %s\n' "$*" >&2
    exit 1
}

if [[ ${EUID:-$(id -u)} -ne 0 ]]; then
    fail "run this script with sudo or as root"
fi

for command_name in curl docker; do
    command -v "$command_name" >/dev/null 2>&1 || fail "required command not found: $command_name"
done

docker compose version >/dev/null 2>&1 || fail "Docker Compose v2 is required"
docker info >/dev/null 2>&1 || fail "Docker Engine is not running or this user cannot access it"

release_version="${REFLEX_VERSION:-latest}"
if [[ "$release_version" == "latest" ]]; then
    release_metadata=$(curl --fail --location --silent --show-error --retry 3 \
        --header 'Accept: application/vnd.github+json' \
        --header 'User-Agent: Reflex-server-installer' \
        "${repository_api}/releases/latest") || fail "could not read the latest GitHub release"
    release_version=$(printf '%s\n' "$release_metadata" \
        | sed -n 's/^[[:space:]]*"tag_name":[[:space:]]*"\([^"]*\)".*/\1/p' \
        | head -n 1)
    [[ -n "$release_version" ]] || fail "GitHub did not return a release tag"
fi

[[ "$release_version" =~ ^[A-Za-z0-9._-]+$ ]] || fail "REFLEX_VERSION contains unsupported characters"

install_dir="${REFLEX_INSTALL_DIR:-/opt/reflex}"
[[ "$install_dir" == /* ]] || fail "REFLEX_INSTALL_DIR must be an absolute path"
case "$install_dir" in
    /|/opt|/usr|/etc) fail "REFLEX_INSTALL_DIR must be a dedicated directory" ;;
esac

install -d -m 0755 "$install_dir" "$install_dir/public" "$install_dir/scripts"
source_base="${repository_raw}/${release_version}"

download_file() {
    local relative_path="$1"
    local destination="${install_dir}/${relative_path}"
    local temporary_file

    install -d -m 0755 "$(dirname "$destination")"
    temporary_file=$(mktemp "${destination}.tmp.XXXXXX")
    if ! curl --fail --location --silent --show-error --retry 3 \
        "${source_base}/${relative_path}" --output "$temporary_file"; then
        rm -f -- "$temporary_file"
        fail "could not download ${relative_path} from GitHub"
    fi
    chmod 0644 "$temporary_file"
    mv -f -- "$temporary_file" "$destination"
}

download_file .dockerignore
download_file Caddyfile
download_file Dockerfile
download_file docker-compose.yml
download_file package.json
download_file server.mjs
download_file .env.example
download_file public/app.js
download_file public/index.html
if grep -Fq 'session-file.js' "$install_dir/public/index.html"; then
    download_file public/session-file.js
fi
download_file public/styles.css
download_file scripts/start-turn.sh

generated_admin_password=false
update_configuration="${REFLEX_UPDATE_CONFIG:-false}"
[[ "$update_configuration" == true || "$update_configuration" == false ]] || fail "REFLEX_UPDATE_CONFIG must be true or false"
if [[ ! -f "$install_dir/.env" ]]; then
    existing_value() {
        [[ -f "$install_dir/.env" ]] || return 0
        sed -n "s/^$1=//p" "$install_dir/.env" | head -n 1 || true
    }

    reflex_domain="${REFLEX_DOMAIN:-$(existing_value REFLEX_DOMAIN)}"
    turn_domain="${TURN_DOMAIN:-$(existing_value TURN_DOMAIN)}"
    [[ -n "$reflex_domain" ]] || fail "set REFLEX_DOMAIN before the first install"
    [[ -n "$turn_domain" ]] || fail "set TURN_DOMAIN before the first install"
    [[ "$reflex_domain" =~ ^[A-Za-z0-9][A-Za-z0-9.-]*[A-Za-z0-9]$ ]] || fail "REFLEX_DOMAIN must be a DNS host name"
    [[ "$turn_domain" =~ ^[A-Za-z0-9][A-Za-z0-9.-]*[A-Za-z0-9]$ ]] || fail "TURN_DOMAIN must be a DNS host name"

    command -v openssl >/dev/null 2>&1 || fail "OpenSSL is required to generate server secrets"
    admin_username="${REFLEX_ADMIN_USERNAME:-$(existing_value REFLEX_ADMIN_USERNAME)}"
    admin_username="${admin_username:-reflex-admin}"
    [[ "$admin_username" =~ ^[A-Za-z0-9._-]{3,32}$ ]] || fail "REFLEX_ADMIN_USERNAME must use 3 to 32 letters, digits, dots, underscores, or hyphens"

    admin_password="${REFLEX_ADMIN_PASSWORD:-$(existing_value REFLEX_ADMIN_PASSWORD)}"
    if [[ -z "$admin_password" ]]; then
        admin_password=$(openssl rand -hex 16)
        generated_admin_password=true
    fi
    [[ "$admin_password" =~ ^[A-Za-z0-9_-]{12,128}$ ]] || fail "REFLEX_ADMIN_PASSWORD must be at least 12 letters, digits, underscores, or hyphens"

    turn_secret="${TURN_SECRET:-$(existing_value TURN_SECRET)}"
    if [[ -z "$turn_secret" ]]; then
        turn_secret=$(openssl rand -hex 32)
    fi
    [[ "$turn_secret" =~ ^[A-Za-z0-9_-]{32,256}$ ]] || fail "TURN_SECRET must be at least 32 letters, digits, underscores, or hyphens"

    docker_ipv6="${REFLEX_DOCKER_IPV6:-$(existing_value REFLEX_DOCKER_IPV6)}"
    docker_ipv6="${docker_ipv6:-false}"
    allow_registration="${REFLEX_ALLOW_REGISTRATION:-$(existing_value REFLEX_ALLOW_REGISTRATION)}"
    allow_registration="${allow_registration:-false}"
    [[ "$docker_ipv6" == true || "$docker_ipv6" == false ]] || fail "REFLEX_DOCKER_IPV6 must be true or false"
    [[ "$allow_registration" == true || "$allow_registration" == false ]] || fail "REFLEX_ALLOW_REGISTRATION must be true or false"
    turn_external_ip="${TURN_EXTERNAL_IP:-$(existing_value TURN_EXTERNAL_IP)}"
    if [[ -n "$turn_external_ip" && ! "$turn_external_ip" =~ ^[A-Fa-f0-9.:/]+$ ]]; then
        fail "TURN_EXTERNAL_IP must contain only IP address characters and an optional slash"
    fi
    turn_urls="${REFLEX_TURN_URLS:-$(existing_value REFLEX_TURN_URLS)}"
    if [[ "$turn_urls" == *$'\n'* || "$turn_urls" == *$'\r'* ]]; then
        fail "REFLEX_TURN_URLS must be a comma-separated list of TURN URLs"
    fi

    configuration_file=$(mktemp "${install_dir}/.env.tmp.XXXXXX")
    {
        printf 'REFLEX_DOMAIN=%s\n' "$reflex_domain"
        printf 'TURN_DOMAIN=%s\n' "$turn_domain"
        printf 'TURN_SECRET=%s\n' "$turn_secret"
        printf 'REFLEX_DOCKER_IPV6=%s\n' "$docker_ipv6"
        printf 'REFLEX_ADMIN_USERNAME=%s\n' "$admin_username"
        printf 'REFLEX_ADMIN_PASSWORD=%s\n' "$admin_password"
        printf 'REFLEX_ALLOW_REGISTRATION=%s\n' "$allow_registration"
        if [[ -n "$turn_external_ip" ]]; then
            printf 'TURN_EXTERNAL_IP=%s\n' "$turn_external_ip"
        fi
        if [[ -n "$turn_urls" ]]; then
            printf 'REFLEX_TURN_URLS=%s\n' "$turn_urls"
        fi
    } > "$configuration_file"
    chmod 0600 "$configuration_file"
    mv -f -- "$configuration_file" "$install_dir/.env"
elif [[ "$update_configuration" == true ]]; then
    [[ "${REFLEX_DOMAIN:-}" =~ ^[A-Za-z0-9][A-Za-z0-9.-]*[A-Za-z0-9]$ ]] || fail "set REFLEX_DOMAIN to a DNS host name"
    [[ "${TURN_DOMAIN:-}" =~ ^[A-Za-z0-9][A-Za-z0-9.-]*[A-Za-z0-9]$ ]] || fail "set TURN_DOMAIN to a DNS host name"
    [[ "${REFLEX_DOCKER_IPV6:-}" == true || "${REFLEX_DOCKER_IPV6:-}" == false ]] || fail "REFLEX_DOCKER_IPV6 must be true or false"
    configuration_file=$(mktemp "${install_dir}/.env.tmp.XXXXXX")
    {
        sed -E '/^[[:space:]]*(export[[:space:]]+)?(REFLEX_DOMAIN|TURN_DOMAIN|REFLEX_DOCKER_IPV6)[[:space:]]*=/d' "$install_dir/.env"
        printf '\nREFLEX_DOMAIN=%s\nTURN_DOMAIN=%s\nREFLEX_DOCKER_IPV6=%s\n' "$REFLEX_DOMAIN" "$TURN_DOMAIN" "$REFLEX_DOCKER_IPV6"
    } > "$configuration_file"
    mv -f -- "$configuration_file" "$install_dir/.env"
fi

chmod 0600 "$install_dir/.env"
compose=(docker compose --project-name reflex --project-directory "$install_dir" --env-file "$install_dir/.env" --file "$install_dir/docker-compose.yml")
(
    unset REFLEX_DOMAIN TURN_DOMAIN TURN_SECRET TURN_EXTERNAL_IP REFLEX_TURN_URLS
    unset REFLEX_DOCKER_IPV6 REFLEX_ADMIN_USERNAME REFLEX_ADMIN_PASSWORD REFLEX_ALLOW_REGISTRATION
    "${compose[@]}" up -d --build --wait
    "${compose[@]}" ps
)
printf '%s\n' "$release_version" > "$install_dir/.reflex-version"

printf '\nReflex %s is installed in %s\n' "$release_version" "$install_dir"
web_domain="${REFLEX_DOMAIN:-}"
if [[ -z "$web_domain" ]]; then
    web_domain=$(sed -n 's/^REFLEX_DOMAIN=//p' "$install_dir/.env" | head -n 1)
fi
if [[ -n "$web_domain" ]]; then
    printf 'Web address: https://%s\n' "$web_domain"
else
    printf 'Check REFLEX_DOMAIN in %s/.env for the web address\n' "$install_dir"
fi
if [[ "$generated_admin_password" == true ]]; then
    printf 'Initial admin username: %s\n' "$admin_username"
    printf 'Initial admin password: %s\n' "$admin_password"
    printf 'Save this password. It is also stored in %s/.env\n' "$install_dir"
fi
