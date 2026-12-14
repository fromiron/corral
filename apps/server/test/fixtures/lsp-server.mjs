import {
  ApplyWorkspaceEditRequest,
  CodeActionRequest,
  CodeActionResolveRequest,
  createProtocolConnection,
  DefinitionRequest,
  DidOpenTextDocumentNotification,
  DocumentDiagnosticRequest,
  DocumentSymbolRequest,
  ExitNotification,
  InitializedNotification,
  InitializeRequest,
  PublishDiagnosticsNotification,
  ReferencesRequest,
  RenameRequest,
  ResponseError,
  ShutdownRequest,
} from 'vscode-languageserver-protocol/node';

const mode = process.argv[2] ?? 'normal';
const connection = createProtocolConnection(process.stdin, process.stdout);
let document;
const diagnostic = {
  range: { start: { line: 0, character: 2 }, end: { line: 0, character: 4 } },
  severity: 2,
  message: 'Fixture diagnostic',
};
connection.onRequest(InitializeRequest.type, () => {
  if (mode === 'initialize_hang') return new Promise(() => {});
  if (mode === 'initialize_error')
    throw new ResponseError(
      -32603,
      'language server /private/example sk-privatefixture12345 refused initialization',
    );
  return {
    capabilities: {
      positionEncoding: mode === 'utf8' ? 'utf-8' : 'utf-16',
      definitionProvider: true,
      documentSymbolProvider: mode !== 'no_symbols',
      referencesProvider: true,
      renameProvider: true,
      codeActionProvider: { resolveProvider: true },
      textDocumentSync: 1,
      ...(mode === 'pull'
        ? { diagnosticProvider: { interFileDependencies: false, workspaceDiagnostics: false } }
        : {}),
    },
  };
});
connection.onNotification(InitializedNotification.type, () => {});
connection.onNotification(DidOpenTextDocumentNotification.type, async (params) => {
  document = params.textDocument;
  process.stderr.write('READY\n');
  if (mode === 'exit_on_shutdown' || mode === 'no_diagnostics' || mode === 'query_hang') return;
  if (mode === 'oversized') {
    process.stdout.write('x'.repeat(9 * 1024 * 1024));
    return;
  }
  if (mode === 'apply_edit') {
    const reply = await connection.sendRequest(ApplyWorkspaceEditRequest.type, {
      edit: { changes: { [document.uri]: [{ range: diagnostic.range, newText: 'changed' }] } },
    });
    diagnostic.message = `applied=${reply.applied}`;
  }
  await connection.sendNotification(PublishDiagnosticsNotification.type, {
    uri: document.uri,
    version: mode === 'wrong_version' ? document.version + 1 : document.version,
    diagnostics: [diagnostic],
  });
});
connection.onRequest(DocumentSymbolRequest.type, () => {
  const range = (line, start, end) => ({
    start: { line, character: start },
    end: { line, character: end },
  });
  if (mode === 'flat_symbols' || mode === 'wrong_symbols')
    return [
      {
        name: 'value',
        kind: 13,
        location: {
          uri: mode === 'wrong_symbols' ? new URL('./b.txt', document.uri).href : document.uri,
          range: range(0, 2, 7),
        },
      },
    ];
  if (mode === 'many_symbols')
    return Array.from({ length: 65 }, (_, i) => ({
      name: 'method' + i,
      kind: 6,
      range: range(0, 2, 7),
      selectionRange: range(0, 2, 7),
    }));
  if (mode === 'bad_symbols')
    return [{ name: 'broken', kind: 6, range: range(2, 0, 10), selectionRange: range(3, 0, 1) }];
  return [
    {
      name: 'Cart',
      kind: 5,
      range: { start: { line: 1, character: 0 }, end: { line: 3, character: 1 } },
      selectionRange: range(1, 6, 10),
      children: [
        { name: 'total', kind: 6, range: range(2, 2, 22), selectionRange: range(2, 2, 7) },
      ],
    },
  ];
});
connection.onRequest(DefinitionRequest.type, (params) => {
  if (mode === 'query_hang') return new Promise(() => {});
  return {
    uri:
      mode === 'out_of_scope'
        ? 'file:///outside-the-worktree.txt'
        : mode === 'other_file'
          ? new URL('./b.txt', document.uri).href
          : document.uri,
    range: { start: params.position, end: params.position },
  };
});
connection.onRequest(ReferencesRequest.type, (params) => [
  { uri: document.uri, range: { start: params.position, end: params.position } },
]);
connection.onRequest(RenameRequest.type, (params) => ({
  documentChanges: [
    {
      textDocument: {
        uri: document.uri,
        version: mode === 'rename_wrong_version' ? document.version + 1 : document.version,
      },
      edits: [
        {
          range: {
            start: params.position,
            end: { ...params.position, character: params.position.character + 5 },
          },
          newText: params.newName,
        },
      ],
    },
  ],
}));
connection.onRequest(CodeActionRequest.type, () => [
  { title: 'Resolved fix', data: { resolve: true } },
  { title: 'Command only', command: 'fixture.noop' },
]);
connection.onRequest(CodeActionResolveRequest.type, (action) => ({
  ...action,
  edit: {
    changes: {
      [document.uri]: [
        {
          range: { start: { line: 0, character: 2 }, end: { line: 0, character: 7 } },
          newText: 'fixed',
        },
      ],
    },
  },
}));
connection.onRequest(DocumentDiagnosticRequest.type, () => ({ kind: 'full', items: [diagnostic] }));
connection.onRequest(ShutdownRequest.type, () => {
  if (mode === 'exit_on_shutdown') process.exit(0);
  return null;
});
connection.onNotification(ExitNotification.type, () => process.exit(0));
connection.listen();
