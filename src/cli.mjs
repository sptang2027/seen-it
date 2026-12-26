#!/usr/bin/env node
import { createMediaMemoryStore } from './store.mjs';
import { createLocalBoardServer } from './local-board.mjs';
import { SERVER_INFO, handleJsonRpcMessageAsync, startStdioMcpServer } from './mcp-server.mjs';

const args = process.argv.slice(2);

if (args.includes('--help') || args.includes('-h')) {
  process.stdout.write(
    [
      `${SERVER_INFO.name} v${SERVER_INFO.version}`,
      'Zero-dependency local media memory MCP server (stdio JSON-RPC 2.0).',
      '',
      'Usage:',
      '  media-memory-mcp              Start MCP server over stdio',
      '  media-memory-mcp --board      Open Seen It visual board in local browser',
      '  media-memory-mcp --help       Show this help message',
      '  media-memory-mcp --version    Show version',
      '',
      'Environment:',
      '  MEDIA_MEMORY_HOME             Override storage root directory',
      '                                (default: ~/.local/share/media-memory-mcp)',
      '  MEDIA_MEMORY_APP_HTML         Override MCP App HTML resource path (for UI dev)',
      '  MEDIA_MEMORY_BOARD_MODE       Override board mode: auto | embedded | browser',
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

if (args.includes('--board')) {
  const projectArg = args.find((a) => a.startsWith('--project='));
  const board = createLocalBoardServer({
    store,
    handleRpcAsync: handleJsonRpcMessageAsync,
    autoOpen: !args.includes('--no-open'),
  });
  board
    .openBoard(projectArg ? { project: projectArg.slice('--project='.length) } : {})
    .then((info) => {
      process.stdout.write(`Seen It board running at ${info.url}\nPress Ctrl+C to stop.\n`);
    })
    .catch((err) => {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
      store.close();
      process.exit(1);
    });
  const stopBoard = () => {
    board.close();
    store.close();
    process.exit(0);
  };
  process.on('SIGINT', stopBoard);
  process.on('SIGTERM', stopBoard);
} else {
  const server = startStdioMcpServer({
    store,
    enableLocalBoard: true,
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
}
