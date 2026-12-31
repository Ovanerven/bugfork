#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { FakeBackend, HttpBackend } from "./backend.js";
import { createServer } from "./server.js";

const backend = process.argv.includes("--fake") ? new FakeBackend() : new HttpBackend();
const server = createServer(backend, process.env.BUGFORK_ACTOR || "mcp");
await server.connect(new StdioServerTransport());
