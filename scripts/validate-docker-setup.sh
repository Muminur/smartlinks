#!/bin/bash

# ==============================================
# Docker Setup Validation Script
# Validates Docker configuration and environment
# ==============================================
# Usage: scripts/validate-docker-setup.sh [--prod]
#   --prod   check .env for docker-compose.prod.yml: the domain and HTTPS
#            settings become required, and ports 80 and 443 are checked

PROD_MODE=false
for arg in "$@"; do
    case "$arg" in
        --prod) PROD_MODE=true ;;
        -h | --help)
            echo "Usage: $0 [--prod]"
            echo "  --prod   check .env for docker-compose.prod.yml (domain, HTTPS, ports 80 and 443)"
            exit 0
            ;;
        *)
            echo "Unknown option: $arg (try --help)" >&2
            exit 2
            ;;
    esac
done

# Paths below are relative to the repository root
cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 1

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Counters
PASSED=0
FAILED=0
WARNINGS=0

# Print functions
print_header() {
    echo -e "\n${BLUE}========================================${NC}"
    echo -e "${BLUE}$1${NC}"
    echo -e "${BLUE}========================================${NC}\n"
}

print_success() {
    echo -e "${GREEN}✓${NC} $1"
    ((PASSED++))
}

print_error() {
    echo -e "${RED}✗${NC} $1"
    ((FAILED++))
}

print_warning() {
    echo -e "${YELLOW}⚠${NC} $1"
    ((WARNINGS++))
}

print_info() {
    echo -e "${BLUE}ℹ${NC} $1"
}

# Check functions
check_command() {
    if command -v "$1" &> /dev/null; then
        local version=$($1 --version 2>&1 | head -n 1)
        print_success "$1 is installed: $version"
        return 0
    else
        print_error "$1 is not installed"
        return 1
    fi
}

check_file() {
    if [ -f "$1" ]; then
        print_success "File exists: $1"
        return 0
    else
        print_error "File missing: $1"
        return 1
    fi
}

check_directory() {
    if [ -d "$1" ]; then
        print_success "Directory exists: $1"
        return 0
    else
        print_error "Directory missing: $1"
        return 1
    fi
}

check_env_var() {
    local file=$1
    local var=$2

    if [ -f "$file" ]; then
        if grep -q "^${var}=" "$file" || grep -q "^# ${var}=" "$file"; then
            print_success "Variable defined in $file: $var"
            return 0
        else
            print_warning "Variable missing in $file: $var"
            return 1
        fi
    else
        print_error "File not found: $file"
        return 1
    fi
}

# Value of a variable as Docker Compose resolves it: an exported environment
# variable wins over .env (this is how "make ssl-init DOMAIN=..." arrives), and
# in .env the last assignment wins. Quotes around the value are removed.
env_value() {
    local name=$1 value
    if printenv "$name" > /dev/null 2>&1; then
        printenv "$name"
        return 0
    fi
    [ -f ".env" ] || return 0
    value=$(grep -E "^[[:space:]]*(export[[:space:]]+)?${name}=" ".env" | tail -n 1)
    value=${value#*=}
    value=${value%$'\r'}
    case "$value" in
        \"*\" | \'*\') ;;
        *)
            # A comment may follow a value that is not quoted
            value=${value%%[[:space:]]#*}
            value=${value%"${value##*[![:space:]]}"}
            ;;
    esac
    case "$value" in
        \"*\") value=${value#\"}; value=${value%\"} ;;
        \'*\') value=${value#\'}; value=${value%\'} ;;
    esac
    printf '%s' "$value"
}

lower() {
    printf '%s' "$1" | tr '[:upper:]' '[:lower:]'
}

# Host name in a URL or in host[:port]
host_of() {
    local rest=${1#*://}
    rest=${rest%%/*}
    rest=${rest%%:*}
    lower "$rest"
}

# Whether $1 is a bare host name that Let's Encrypt can issue a certificate for
is_public_host() {
    local host pattern='^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]([a-z0-9-]*[a-z0-9])?$'
    host=$(lower "$1")
    [[ $host =~ $pattern ]] || return 1
    case "$host" in
        *.localhost | *.local | *.test | *.invalid | *.example | \
        example.com | example.net | example.org | *.example.com | *.example.net | *.example.org)
            return 1 ;;
    esac
    return 0
}

# Whether $1 is an email address that Let's Encrypt accepts for an account
is_own_email() {
    local pattern='^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
    [[ $1 =~ $pattern ]] || return 1
    case "$(lower "$1")" in
        *@example.com | *@example.net | *@example.org)
            return 1 ;;
    esac
    return 0
}

# Whether the certificate from "make ssl-init" will be valid for host $1.
# CERT_NAMES is DOMAIN plus CERT_EXTRA_DOMAINS.
certificate_covers() {
    local name
    for name in $CERT_NAMES; do
        [ "$name" = "$1" ] && return 0
    done
    return 1
}

# A public address that browsers open: $1 is the variable, $2 its value
check_public_url() {
    local host
    if [[ $2 != https://* ]]; then
        print_error "$1 must start with https:// in production (browsers only send the session cookie over HTTPS), but it is \"$2\""
        return 0
    fi
    host=$(host_of "$2")
    if certificate_covers "$host"; then
        print_success "$1 is an HTTPS address on a certificate name: $2"
    else
        print_warning "$1 is on $host, which the certificate will not cover. Add $host to CERT_EXTRA_DOMAINS"
    fi
    return 0
}

# The settings that docker-compose.prod.yml, nginx and certbot need for HTTPS
check_https_settings() {
    local domain email extra frontend api short cors name value site

    domain=$(env_value DOMAIN)
    email=$(env_value LETSENCRYPT_EMAIL)
    extra=$(env_value CERT_EXTRA_DOMAINS | tr ',' ' ')
    frontend=$(env_value FRONTEND_URL)
    api=$(env_value API_URL)
    short=$(env_value SHORT_DOMAIN)
    cors=$(env_value CORS_ORIGIN | tr ',' ' ')
    # For the messages about defaults
    site=${domain:-<DOMAIN>}

    # The lists below are split on spaces; without this a * in them would
    # turn into file names
    set -f

    if [ -z "$domain" ]; then
        print_error "DOMAIN is empty. Set it to the host name of the site, for example DOMAIN=links.example.com"
    elif is_public_host "$domain"; then
        print_success "DOMAIN is a host name: $domain"
    else
        print_error "DOMAIN must be the bare host name of a domain you own (no https://, port or path), but it is \"$domain\""
    fi

    if [ -z "$email" ]; then
        print_error "LETSENCRYPT_EMAIL is empty. \"make ssl-init\" registers the Let's Encrypt account with it"
    elif is_own_email "$email"; then
        print_success "LETSENCRYPT_EMAIL is an email address: $email"
    else
        print_error "LETSENCRYPT_EMAIL must be one email address of your own, but it is \"$email\""
    fi

    for name in $extra; do
        if is_public_host "$name"; then
            print_success "CERT_EXTRA_DOMAINS entry is a host name: $name"
        else
            print_error "CERT_EXTRA_DOMAINS must list bare host names of domains you own, but it contains \"$name\""
        fi
    done

    CERT_NAMES=$(lower "$domain $extra")

    if [ -z "$frontend" ]; then
        print_info "FRONTEND_URL is not set: https://$site is used"
    else
        check_public_url FRONTEND_URL "$frontend"
    fi

    if [ -z "$api" ]; then
        print_info "API_URL is not set: https://$site/api is used"
    else
        check_public_url API_URL "$api"
        if [[ $api != */api ]]; then
            print_error "API_URL must end in /api, but it is \"$api\""
        fi
    fi

    if [ -z "$short" ]; then
        print_info "SHORT_DOMAIN is not set: $site is used"
    elif [[ $short == *://* || $short == */* ]] || ! is_public_host "$(host_of "$short")"; then
        print_error "SHORT_DOMAIN must be a public host name without https:// or a path, but it is \"$short\""
    elif certificate_covers "$(host_of "$short")"; then
        print_success "SHORT_DOMAIN is a certificate name: $short"
    else
        print_warning "SHORT_DOMAIN is $short, which the certificate will not cover. Add it to CERT_EXTRA_DOMAINS"
    fi

    for name in $cors; do
        if [[ $name != https://* ]]; then
            print_warning "CORS_ORIGIN allows \"$name\", which is not an https:// address"
        fi
    done

    # Development addresses that a .env made for local use may still carry
    for name in BACKEND_URL GOOGLE_CALLBACK_URL GITHUB_CALLBACK_URL; do
        value=$(env_value "$name")
        if [ -n "$value" ] && [[ $value != https://* ]]; then
            print_warning "$name is \"$value\", not an https:// address. Remove the line to get the production default"
        fi
    done

    set +f
}

# Main validation
print_header "Docker Setup Validation"

# 1. Check required software
print_header "1. Checking Required Software"
check_command "docker"
if docker compose version &> /dev/null; then
    print_success "Docker Compose v2 is installed"
else
    print_error "Docker Compose v2 (\"docker compose\") is not installed"
fi
check_command "git"
if ! command -v make &> /dev/null; then
    print_warning "make is not installed. Run the docker compose commands directly instead."
fi

# 2. Check Docker is running
print_header "2. Checking Docker Status"
if docker ps &> /dev/null; then
    print_success "Docker daemon is running"
else
    print_error "Docker daemon is not running. Please start Docker."
fi

# 3. Check required files
print_header "3. Checking Required Files"
check_file "docker-compose.yml"
check_file "docker-compose.prod.yml"
check_file ".env.example"
check_file "Makefile"

# 4. Check Dockerfiles
print_header "4. Checking Dockerfiles"
check_file "docker/frontend.Dockerfile"
check_file "docker/backend.Dockerfile"
check_file "docker/nginx/nginx.conf"
check_file "docker/nginx/site.sh"
check_file "docker/nginx/sites/http.conf"
check_file "docker/nginx/sites/https.conf"
check_file "docker/nginx/includes/routes.conf"
check_file "docker/nginx/includes/acme-challenge.conf"
check_file "docker/certbot/certbot.sh"

# 5. Check .dockerignore files
print_header "5. Checking .dockerignore Files"
check_file "frontend/.dockerignore"
check_file "backend/.dockerignore"

# 6. Check environment files
print_header "6. Checking Environment Files"
check_file "frontend/.env.example"
check_file "backend/.env.example"

if [ -f ".env" ]; then
    print_success "Root .env file exists"
else
    print_warning "Root .env file not found. Run: make setup"
fi

if [ -f "frontend/.env.local" ]; then
    print_success "Frontend .env.local exists"
else
    print_warning "Frontend .env.local not found. Run: cp frontend/.env.example frontend/.env.local"
fi

if [ -f "backend/.env" ]; then
    print_success "Backend .env exists"
else
    print_warning "Backend .env not found. Run: cp backend/.env.example backend/.env"
fi

# 7. Check required directories
print_header "7. Checking Required Directories"
check_directory "frontend"
check_directory "backend"
check_directory "docker"
check_directory "docker/nginx"
check_file "backend/package-lock.json"
check_file "frontend/package-lock.json"

# 8. Validate critical environment variables
print_header "8. Validating Environment Variables"
if [ -f ".env" ]; then
    check_env_var ".env" "MONGO_USER"
    check_env_var ".env" "MONGO_PASSWORD"
    check_env_var ".env" "REDIS_PASSWORD"
    check_env_var ".env" "JWT_SECRET"
    check_env_var ".env" "JWT_REFRESH_SECRET"

    # Check for default/insecure values
    if grep -qE "^JWT_(REFRESH_)?SECRET=your-super-secret" ".env" 2>/dev/null; then
        print_warning "The JWT secrets are the example values. The production setup refuses to start with them."
    fi

    if grep -q "MONGO_PASSWORD=admin123" ".env" 2>/dev/null; then
        print_warning "MongoDB password is using default value. Change it for production!"
    fi
else
    print_warning "Cannot validate .env variables - file not found"
fi

# 9. Validate the domain and HTTPS settings of the production setup
print_header "9. Validating Domain and HTTPS Settings (production)"
if [ ! -f ".env" ]; then
    print_warning "Cannot validate the HTTPS settings - .env not found"
elif [ "$PROD_MODE" = true ] || [ -n "$(env_value DOMAIN)" ]; then
    check_https_settings
else
    print_info "DOMAIN is not set: only docker-compose.prod.yml needs it. Check a production .env with --prod"
fi

# 10. Check Docker Compose syntax
print_header "10. Validating Docker Compose Files"
if docker compose config &> /dev/null; then
    print_success "docker-compose.yml syntax is valid"
else
    print_error "docker-compose.yml has syntax errors"
fi

# Without --prod the question is only whether the file itself is valid, so a
# stand-in fills DOMAIN, the one required variable without a development value
prod_config() {
    if [ "$PROD_MODE" = true ] || [ -n "$(env_value DOMAIN)" ]; then
        docker compose -f docker-compose.prod.yml config
    else
        DOMAIN=stand-in.invalid docker compose -f docker-compose.prod.yml config
    fi
}

if prod_config &> /dev/null; then
    print_success "docker-compose.prod.yml is valid"
elif [ ! -f ".env" ]; then
    print_warning "docker-compose.prod.yml needs a .env file"
else
    print_error "docker-compose.prod.yml has errors. Run: docker compose -f docker-compose.prod.yml config"
fi

# 11. Check port availability
print_header "11. Checking Port Availability"
check_port() {
    local port=$1
    if ! command -v lsof &> /dev/null; then
        print_info "Cannot check port $port (lsof is not installed)"
    elif lsof -Pi :$port -sTCP:LISTEN -t >/dev/null 2>&1; then
        print_warning "Port $port is already in use"
        return 1
    else
        print_success "Port $port is available"
        return 0
    fi
}

if [ "$PROD_MODE" = true ]; then
    # The production setup publishes nginx only
    check_port 80    # HTTP: redirect to HTTPS, and the Let's Encrypt challenge
    check_port 443   # HTTPS
else
    check_port 3000  # Frontend
    check_port 5000  # Backend
    check_port 27017 # MongoDB
    check_port 6379  # Redis
    check_port 80    # Nginx
fi

# 12. Check disk space
print_header "12. Checking Disk Space"
if command -v df &> /dev/null; then
    available_space=$(df -h . | awk 'NR==2 {print $4}')
    print_info "Available disk space: $available_space"

    # Convert to GB for comparison (simplified)
    available_gb=$(df -Pk . | awk 'NR==2 {print int($4 / 1048576)}')
    if [ "$available_gb" -lt 5 ]; then
        print_warning "Low disk space. At least 5GB recommended."
    else
        print_success "Sufficient disk space available"
    fi
fi

# 13. Check Docker resources
print_header "13. Checking Docker Resources"
if command -v docker &> /dev/null && docker info &> /dev/null; then
    total_mem=$(docker info 2>/dev/null | grep "Total Memory" | awk '{print $3, $4}')
    print_info "Docker total memory: $total_mem"

    cpus=$(docker info 2>/dev/null | grep "CPUs" | awk '{print $2}')
    print_info "Docker CPUs: $cpus"
fi

# Summary
print_header "Validation Summary"
echo -e "${GREEN}Passed:${NC} $PASSED"
echo -e "${RED}Failed:${NC} $FAILED"
echo -e "${YELLOW}Warnings:${NC} $WARNINGS"

echo -e "\n"
if [ $FAILED -eq 0 ]; then
    echo -e "${GREEN}✓ Docker setup validation passed!${NC}"
    if [ "$PROD_MODE" = true ]; then
        echo -e "${GREEN}You can proceed with: make prod-build prod-up, then make ssl-test and make ssl-init${NC}"
    else
        echo -e "${GREEN}You can proceed with: docker compose up --build${NC}"
    fi
    exit 0
else
    echo -e "${RED}✗ Docker setup validation failed!${NC}"
    echo -e "${YELLOW}Please fix the errors above before proceeding.${NC}"
    exit 1
fi
