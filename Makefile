# ==============================================
# Shortlinks - Makefile
# Quick commands for Docker and development
# ==============================================

.PHONY: help setup install dev-memory build build-nc up dev down down-v restart logs logs-backend logs-frontend logs-mongodb logs-redis logs-nginx ps stats shell-backend shell-frontend shell-mongodb shell-redis test test-backend test-frontend lint-backend lint-frontend clean prune backup-db restore-db health prod-check prod-build prod-up prod-down prod-logs ssl-test ssl-init ssl-renew ssl-status network volumes update

# Docker Compose v2. With the old standalone binary: make up COMPOSE=docker-compose
COMPOSE ?= docker compose

# The production targets take DOMAIN, LETSENCRYPT_EMAIL and CERT_EXTRA_DOMAINS from
# .env. A value given to make wins over .env, because make passes its arguments on
# to Compose as environment variables:
#   make ssl-init DOMAIN=links.example.com LETSENCRYPT_EMAIL=you@your-company.com
# They are deliberately not assigned or exported here: an empty value from this
# file would hide the one in .env.
# Extra arguments for certbot in ssl-renew, for example CERTBOT_ARGS=--force-renewal
CERTBOT_ARGS ?=

# Default target
.DEFAULT_GOAL := help

# Colors for output
BLUE := \033[0;34m
GREEN := \033[0;32m
YELLOW := \033[0;33m
RED := \033[0;31m
NC := \033[0m # No Color

## help: Show this help message
help:
	@echo "$(BLUE)Shortlinks - Available Commands$(NC)"
	@echo ""
	@sed -n 's/^##//p' ${MAKEFILE_LIST} | column -t -s ':' | sed -e 's/^/ /'

## setup: Initial project setup
setup:
	@echo "$(GREEN)Setting up project...$(NC)"
	@test -f .env && echo ".env already exists" || cp .env.example .env
	@test -f frontend/.env.local && echo "frontend/.env.local already exists" || cp frontend/.env.example frontend/.env.local
	@test -f backend/.env && echo "backend/.env already exists" || cp backend/.env.example backend/.env
	@echo "$(GREEN)Setup complete! Please edit .env files with your configuration.$(NC)"

## install: Install dependencies for frontend and backend
install:
	@echo "$(GREEN)Installing dependencies...$(NC)"
	@cd frontend && npm install
	@cd backend && npm install
	@echo "$(GREEN)Dependencies installed!$(NC)"

## dev-memory: Run the backend without Docker, MongoDB or Redis (data is lost on exit)
dev-memory:
	@cd backend && npm run dev:memory

## build: Build all Docker images
build:
	@echo "$(GREEN)Building Docker images...$(NC)"
	@$(COMPOSE) build
	@echo "$(GREEN)Build complete!$(NC)"

## build-nc: Build all Docker images without cache
build-nc:
	@echo "$(GREEN)Building Docker images (no cache)...$(NC)"
	@$(COMPOSE) build --no-cache
	@echo "$(GREEN)Build complete!$(NC)"

## up: Start all services in detached mode
up:
	@echo "$(GREEN)Starting services...$(NC)"
	@$(COMPOSE) up -d
	@echo "$(GREEN)Services started!$(NC)"
	@echo "$(YELLOW)Frontend: http://localhost:3000$(NC)"
	@echo "$(YELLOW)Backend: http://localhost:5000$(NC)"
	@echo "$(YELLOW)Nginx: http://localhost:80$(NC)"

## dev: Start all services with logs
dev:
	@echo "$(GREEN)Starting services in development mode...$(NC)"
	@$(COMPOSE) up

## down: Stop all services
down:
	@echo "$(RED)Stopping services...$(NC)"
	@$(COMPOSE) down
	@echo "$(GREEN)Services stopped!$(NC)"

## down-v: Stop all services and remove volumes
down-v:
	@echo "$(RED)Stopping services and removing volumes...$(NC)"
	@$(COMPOSE) down -v
	@echo "$(GREEN)Services stopped and volumes removed!$(NC)"

## restart: Restart all services
restart: down up
	@echo "$(GREEN)Services restarted!$(NC)"

## logs: View logs from all services
logs:
	@$(COMPOSE) logs -f

## logs-backend: View backend logs
logs-backend:
	@$(COMPOSE) logs -f backend

## logs-frontend: View frontend logs
logs-frontend:
	@$(COMPOSE) logs -f frontend

## logs-mongodb: View MongoDB logs
logs-mongodb:
	@$(COMPOSE) logs -f mongodb

## logs-redis: View Redis logs
logs-redis:
	@$(COMPOSE) logs -f redis

## logs-nginx: View Nginx logs
logs-nginx:
	@$(COMPOSE) logs -f nginx

## ps: List all running containers
ps:
	@$(COMPOSE) ps

## stats: Show container resource usage
stats:
	@docker stats

## shell-backend: Open shell in backend container
shell-backend:
	@$(COMPOSE) exec backend sh

## shell-frontend: Open shell in frontend container
shell-frontend:
	@$(COMPOSE) exec frontend sh

## shell-mongodb: Open MongoDB shell
shell-mongodb:
	@$(COMPOSE) exec mongodb sh -c 'mongosh -u "$$MONGO_INITDB_ROOT_USERNAME" -p "$$MONGO_INITDB_ROOT_PASSWORD"'

## shell-redis: Open Redis CLI
shell-redis:
	@$(COMPOSE) exec redis redis-cli

## test: Run all tests (on this machine)
test: test-backend test-frontend

## test-backend: Run backend tests (on this machine: the in-memory MongoDB does not run on Alpine)
test-backend:
	@echo "$(GREEN)Running backend tests...$(NC)"
	@cd backend && npm test

## test-frontend: Run frontend tests (on this machine)
test-frontend:
	@echo "$(GREEN)Running frontend tests...$(NC)"
	@cd frontend && npm test

## lint-backend: Lint backend code
lint-backend:
	@echo "$(GREEN)Linting backend code...$(NC)"
	@$(COMPOSE) exec backend npm run lint

## lint-frontend: Lint frontend code
lint-frontend:
	@echo "$(GREEN)Linting frontend code...$(NC)"
	@$(COMPOSE) exec frontend npm run lint

## clean: Clean up containers, images, and volumes
clean:
	@echo "$(RED)Cleaning up Docker resources...$(NC)"
	@$(COMPOSE) down -v --rmi all --remove-orphans
	@echo "$(GREEN)Cleanup complete!$(NC)"

## prune: Remove all unused Docker resources
prune:
	@echo "$(RED)Pruning unused Docker resources...$(NC)"
	@docker system prune -af --volumes
	@echo "$(GREEN)Prune complete!$(NC)"

## backup-db: Backup MongoDB database
backup-db:
	@echo "$(GREEN)Backing up MongoDB...$(NC)"
	@$(COMPOSE) exec mongodb sh -c 'mongodump -u "$$MONGO_INITDB_ROOT_USERNAME" -p "$$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin -o /backup'
	@echo "$(GREEN)Backup complete! Check MongoDB container /backup directory$(NC)"

## restore-db: Restore MongoDB database
restore-db:
	@echo "$(GREEN)Restoring MongoDB...$(NC)"
	@$(COMPOSE) exec mongodb sh -c 'mongorestore -u "$$MONGO_INITDB_ROOT_USERNAME" -p "$$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin /backup'
	@echo "$(GREEN)Restore complete!$(NC)"

## health: Check health of all services
health:
	@echo "$(GREEN)Checking service health...$(NC)"
	@curl -f http://localhost:5000/api/health || echo "$(RED)Backend unhealthy$(NC)"
	@curl -f http://localhost:3000/api/health || echo "$(RED)Frontend unhealthy$(NC)"
	@curl -f http://localhost:80/health || echo "$(RED)Nginx unhealthy$(NC)"
	@echo "$(GREEN)Health check complete!$(NC)"

## prod-check: Check .env and the Docker setup for production, including the HTTPS settings
prod-check:
	@bash scripts/validate-docker-setup.sh --prod

## prod-build: Build production images
prod-build:
	@echo "$(GREEN)Building production images...$(NC)"
	@$(COMPOSE) -f docker-compose.prod.yml build
	@echo "$(GREEN)Production build complete!$(NC)"

## prod-up: Start production services
prod-up:
	@echo "$(GREEN)Starting production services...$(NC)"
	@$(COMPOSE) -f docker-compose.prod.yml up -d
	@echo "$(GREEN)Production services started!$(NC)"
	@echo "$(YELLOW)nginx serves plain HTTP until a certificate exists. First deployment - run make ssl-test, then make ssl-init$(NC)"

## prod-down: Stop production services
prod-down:
	@echo "$(RED)Stopping production services...$(NC)"
	@$(COMPOSE) -f docker-compose.prod.yml down
	@echo "$(GREEN)Production services stopped!$(NC)"

## prod-logs: View production logs
prod-logs:
	@$(COMPOSE) -f docker-compose.prod.yml logs -f

## ssl-test: Rehearse ssl-init against the Let's Encrypt staging server (saves nothing)
ssl-test:
	@echo "$(GREEN)Rehearsing the certificate request...$(NC)"
	@$(COMPOSE) -f docker-compose.prod.yml run --rm certbot test

## ssl-init: Get the Let's Encrypt certificate for DOMAIN and switch nginx to HTTPS (needs prod-up first)
ssl-init:
	@echo "$(GREEN)Requesting the SSL certificate...$(NC)"
	@$(COMPOSE) -f docker-compose.prod.yml run --rm certbot issue
	@$(COMPOSE) -f docker-compose.prod.yml exec -T nginx sh /etc/nginx/app/site.sh reload
	@echo "$(GREEN)HTTPS is on. The certbot service renews the certificate by itself.$(NC)"

## ssl-renew: Renew the SSL certificate now if it is due (it also renews by itself)
ssl-renew:
	@echo "$(GREEN)Renewing the SSL certificate...$(NC)"
	@$(COMPOSE) -f docker-compose.prod.yml run --rm certbot renew $(CERTBOT_ARGS)
	@$(COMPOSE) -f docker-compose.prod.yml exec -T nginx sh /etc/nginx/app/site.sh reload
	@echo "$(GREEN)Renewal finished!$(NC)"

## ssl-status: Show the SSL certificate, its names and its expiry date
ssl-status:
	@$(COMPOSE) -f docker-compose.prod.yml run --rm certbot status

## network: Show Docker network information
network:
	@docker network ls --filter name=tinyurl-network

## volumes: Show Docker volumes
volumes:
	@docker volume ls --filter label=com.docker.compose.volume

## update: Update all Docker images
update:
	@echo "$(GREEN)Updating Docker images...$(NC)"
	@$(COMPOSE) pull
	@echo "$(GREEN)Images updated!$(NC)"
