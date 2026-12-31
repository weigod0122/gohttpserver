BINARY := bin/gohttpserver

.PHONY: build test race vet check test-ui clean release

build:
	./scripts/build.sh --local $(BINARY)

test:
	go test -mod=readonly ./...

race:
	go test -mod=readonly -race -count=1 ./...

vet:
	go vet -mod=readonly ./...

check: test vet

test-ui: build
	GHS_BIN=$(abspath $(BINARY)) node scripts/ui-regression.cjs

release:
	./scripts/build.sh

clean:
	rm -rf bin dist
