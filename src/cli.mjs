#!/usr/bin/env node
import { createMediaMemoryStore } from './store.mjs';
import { SERVER_INFO, startStdioMcpServer } from './mcp-server.mjs';

const args = process.argv.slice(2);

if (args.includes('--help') || args.includes('-h')) {
  process.stdout.write(
    [
      `${SERVER_INFO.name} v${SERVER_INFO.version}`,
      'Zero-dependency local media memory MCP server (stdio JSON-RPC 2.0).',
      '',
      'Usage:',
      '  media-memory-mcp              Start MCP server over stdio',
      '  media-memory-mcp --help       Show this help message',
      '  media-memory-mcp --version    Show version',
      '',
      'Environment:',
      '  MEDIA_MEMORY_HOME             Override storage root directory',
      '                                (default: ~/.local/share/media-memory-mcp)',
      '  MEDIA_MEMORY_APP_HTML         Override MCP App HTML resource path (for UI dev)',
      '',
    ].join('\n')
  );
  process.exit(0);
}

if (args.includes('--version') || args.includes('-v')) {
  process.stdout.write(`${SERVER_INFO.version}\n`);
  process.exit(0);
}

const store = createMediaMemoryStore();
const server = startStdioMcpServer({
  store,
  onClose: () => {
    process.exit(0);
  },
});

const handleSignal = () => {
  server.close();
  process.exit(0);
};

process.on('SIGINT', handleSignal);
process.on('SIGTERM', handleSignal);
