import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { ErrorCodes, JsonRpcConnection, ResponseError } from './jsonRpc.ts';

function frame(message: object): Buffer {
  const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }), 'utf8');
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]);
}

function setup() {
  const input = new PassThrough();
  const output = new PassThrough();
  const connection = new JsonRpcConnection(input, output);
  const done = connection.listen();

  const responses = async (count: number) => {
    input.end();
    await done;
    const text = output.read()?.toString('utf8') ?? '';
    const messages: { id: number | null, result?: unknown, error: { code: number } }[] = text
      .split(/Content-Length: \d+\r\n\r\n/)
      .filter(Boolean)
      .map((body: string) => JSON.parse(body));
    expect(messages).toHaveLength(count);
    return messages;
  };

  return { input, connection, responses };
}

describe('JsonRpcConnection', () => {
  it('answers requests split across chunks, counting multibyte lengths in bytes', async () => {
    const { input, connection, responses } = setup();
    connection.onRequest<{ text: string }, string>('echo', ({ text }) => text + '✓');

    const bytes = Buffer.concat([frame({ id: 1, method: 'echo', params: { text: '€uro' } }), frame({ id: 2, method: 'echo', params: { text: 'b' } })]);
    for (let i = 0; i < bytes.length; i += 7) {
      input.write(bytes.subarray(i, i + 7));
    }
    await new Promise(wake => setImmediate(wake));

    expect(await responses(2)).toEqual([
      { jsonrpc: '2.0', id: 1, result: '€uro✓' },
      { jsonrpc: '2.0', id: 2, result: 'b✓' },
    ]);
  });

  it('dispatches notifications without responding', async () => {
    const { input, connection, responses } = setup();
    const received: unknown[] = [];
    connection.onNotification('note', (params) => received.push(params));

    input.write(frame({ method: 'note', params: [1] }));
    input.write(frame({ method: 'unknown/notification' }));
    await new Promise(wake => setImmediate(wake));

    expect(received).toEqual([[1]]);
    await responses(0);
  });

  it('reports unknown methods, handler errors, and invalid JSON', async () => {
    const { input, connection, responses } = setup();
    connection.onRequest('fails', () => { throw new ResponseError(-1, 'nope'); });
    connection.onRequest('throws', () => { throw new Error('boom'); });

    input.write(frame({ id: 1, method: 'missing' }));
    input.write(frame({ id: 2, method: 'fails' }));
    input.write(frame({ id: 3, method: 'throws' }));
    input.write('Content-Length: 3\r\n\r\n{x}');
    await new Promise(wake => setImmediate(wake));

    const messages = await responses(4);
    const byId = messages.map(m => [m.id, m.error.code]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    expect(byId).toEqual([
      [1, ErrorCodes.MethodNotFound],
      [2, -1],
      [3, ErrorCodes.InternalError],
      [null, ErrorCodes.ParseError],
    ]);
  });
});
