BINARY := bin/gohttpserver
PACKAGE := ./cmd/gohttpserver

.PHONY: build test vet check clean release

build:
	mkdir -p $(dir $(BINARY))
	go build -o $(BINARY) $(PACKAGE)

test:
	go test ./...

vet:
	go vet ./...

check: test vet

release:
	./scripts/build.sh

clean:
	rm -rf bin dist
