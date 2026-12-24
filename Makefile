.PHONY: build build-frontend build-frontend-fast build-backend build-all clean clean-data run dev dev-vite docker-build docker-run test typecheck fmt

VERSION ?= dev
FRONTEND_SRCS := $(shell find frontend -maxdepth 4 -not -path 'frontend/node_modules*' -not -path 'frontend/dist*' -not -path 'frontend/tests*' -not -name '.DS_Store' -type f 2>/dev/null)
TYPECHECK_STAMP := frontend/node_modules/.cache/vue-tsc.stamp

DEV_ENV := DATABASE_PATH=./data/payambar.db \
	TURN_ENABLED=true \
	TURN_USERNAME=payambar-dev \
	TURN_PASSWORD=payambar-dev-secret \
	STUN_SERVERS=stun:stun.l.google.com:19302 \
	VAPID_PUBLIC_KEY=BK-m223f6sYwqN2cgyv7e5HSLMlXqEUyPuPUz4LVwlqVsjWQVLe7d_Gi9LVVtzb37yv1pPv9kbqiRFheGlcCOnk \
	VAPID_PRIVATE_KEY=xDf-gMEdudmVDlRDY5B5u9p6u2Yte_r78_sjm0BOdoY

$(TYPECHECK_STAMP): $(FRONTEND_SRCS) frontend/tsconfig.json
	@echo "Typechecking frontend..."
	cd frontend && ([ -d node_modules ] || npm ci) && ./node_modules/.bin/vue-tsc --noEmit
	@mkdir -p $(dir $@)
	@touch $@

build-frontend-fast:
	@echo "Building frontend..."
	cd frontend && ([ -d node_modules ] || npm ci) && ./node_modules/.bin/vite build
	rm -rf cmd/payambar/static
	cp -R frontend/dist cmd/payambar/static
	@node -e 'const fs=require("fs"),path=require("path"),crypto=require("crypto");const root="cmd/payambar/static";const walk=(d)=>fs.readdirSync(d,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name)).flatMap((e)=>{const p=path.join(d,e.name);return e.isDirectory()?walk(p):[p];});const h=crypto.createHash("sha256");for(const f of walk(root)){h.update(f);h.update(fs.readFileSync(f));}const buildHash=h.digest("hex").slice(0,12);const assetsDir=path.join(root,"assets");const assets=fs.existsSync(assetsDir)?fs.readdirSync(assetsDir).sort().map((f)=>"/assets/"+f):[];const swPath=path.join(root,"sw.js");let sw=fs.readFileSync(swPath,"utf8");sw=sw.replace(/__BUILD_HASH__/g,buildHash).replace("/*__PRECACHE_ASSETS__*/",assets.map((f)=>JSON.stringify(f)).join(", "));fs.writeFileSync(swPath,sw);console.log("Frontend built in cmd/payambar/static/ (hash: "+buildHash+")");'

typecheck: $(TYPECHECK_STAMP)

build-frontend: $(TYPECHECK_STAMP) build-frontend-fast

build-backend: build-frontend
	@echo "Building backend (version: $(VERSION))..."
	mkdir -p bin
	go build -ldflags "-X main.Version=$(VERSION)" -tags=nomsgpack -o bin/payambar ./cmd/payambar

build-all: build-backend
	@echo "Build complete: bin/payambar"

run: build-backend
	DATABASE_PATH=/tmp/payambar.db bin/payambar

dev: build-frontend-fast
	$(DEV_ENV) go run -tags=nomsgpack ./cmd/payambar

dev-vite: build-frontend-fast
	@$(DEV_ENV) go run -tags=nomsgpack ./cmd/payambar & \
	go_pid=$$!; \
	(cd frontend && npm run dev) & \
	vite_pid=$$!; \
	trap 'kill $$go_pid $$vite_pid 2>/dev/null || true' INT TERM EXIT; \
	wait

clean:
	rm -rf bin/ cmd/payambar/static frontend/dist $(TYPECHECK_STAMP)

clean-data:
	rm -rf data/

docker-build:
	docker build -t payambar:latest .

docker-run:
	docker run -p 8080:8080 \
		-e DATABASE_PATH=/data/payambar.db \
		-e JWT_SECRET=your-secret-key \
		-v payambar_data:/data \
		payambar:latest

test:
	@echo "Running Go tests..."
	go test -race -coverprofile=coverage.out ./...
	@echo "Coverage report:"
	go tool cover -func=coverage.out
	@echo "Running frontend tests..."
	cd frontend && ([ -d node_modules ] || npm ci) && npm test

fmt:
	@echo "Formatting code..."
	gofmt -w -s .
