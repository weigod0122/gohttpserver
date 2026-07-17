package main

import (
	"log"
	"os"

	"github.com/codeskyblue/gohttpserver/pkg/config"
	"github.com/codeskyblue/gohttpserver/pkg/server"
)

var (
	VERSION   = "unknown"
	BUILDTIME = "unknown time"
	GITCOMMIT = "unknown git commit"
)

func main() {
	build := server.BuildInfo{
		Version:   VERSION,
		BuildTime: BUILDTIME,
		GitCommit: GITCOMMIT,
	}

	cfg, err := config.Parse(os.Args[1:], build.Message())
	if err != nil {
		log.Fatal(err)
	}
	if err := server.Run(cfg, build); err != nil {
		log.Fatal(err)
	}
}
