#!/usr/bin/env node
import { runODataCli } from "./plugin/cli";

void runODataCli(process.argv.slice(2)).then((code) => {
  process.exitCode = code;
});
