#!/usr/bin/env node
// The workspace packages ship TypeScript sources; tsx loads them.
import { register } from "tsx/esm/api";

register();
await import("../src/cli.ts");
