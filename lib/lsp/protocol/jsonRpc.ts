import { Readable, Writable } from "node:stream";

/**
 * Minimal JSON-RPC 2.0 endpoint using the Language Server Protocol's base
 * framing: each message is preceded by a `Content-Length` header (in bytes)
 * and an empty line.
 */

export type MessageId = number | string;

export interface RequestMessage {
  jsonrpc: "2.0";
  id: MessageId;
  method: string;
  params?: unknown;
}

export interface NotificationMessage {
  jsonrpc: "2.0";
  method: string;
  params?: unknown;
}

export interface ResponseMessage {
  jsonrpc: "2.0";
  id: MessageId | null;
  result?: unknown;
  error?: { code: number, message: string };
}

export const ErrorCodes = {
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InternalError: -32603,
  ServerNotInitialized: -32002,
} as const;

export class ResponseError extends Error {
  protected readonly __responseErrorBrand = undefined;

  constructor(public readonly code: number, message: string) {
    super(message);
  }
}

export type RequestHandler<P, R> = (params: P) => R | Promise<R>;
export type NotificationHandler<P> = (params: P) => void;

const HEADER_DELIMITER = "\r\n\r\n";

export class JsonRpcConnection {
  private buffer = Buffer.alloc(0);

  private readonly requestHandlers = new Map<string, RequestHandler<never, unknown>>();
  private readonly notificationHandlers = new Map<string, NotificationHandler<never>>();

  constructor(
    private readonly input: Readable,
    private readonly output: Writable,
  ) { }

  onRequest<P, R>(method: string, handler: RequestHandler<P, R>): this {
    this.requestHandlers.set(method, handler as RequestHandler<never, unknown>);
    return this;
  }

  onNotification<P>(method: string, handler: NotificationHandler<P>): this {
    this.notificationHandlers.set(method, handler as NotificationHandler<never>);
    return this;
  }

  notify(method: string, params?: unknown): void {
    this.write({ jsonrpc: "2.0", method, params } satisfies NotificationMessage);
  }

  /** Processes incoming messages; resolves once the input stream ends. */
  listen(): Promise<void> {
    return new Promise((resolve) => {
      this.input.on("data", (chunk: Buffer) => this.receive(chunk));
      this.input.once("end", () => resolve());
      this.input.once("close", () => resolve());
    });
  }

  private receive(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);

    while (true) {
      const headerEnd = this.buffer.indexOf(HEADER_DELIMITER);
      if (headerEnd < 0) return;

      const header = this.buffer.subarray(0, headerEnd).toString("ascii");
      const length = Number(/Content-Length:\s*(\d+)/i.exec(header)?.[1]);
      const bodyStart = headerEnd + HEADER_DELIMITER.length;

      if (!Number.isInteger(length)) {
        // Unrecoverable framing; drop what we have and wait for a new header.
        this.buffer = this.buffer.subarray(bodyStart);
        this.respondError(null, ErrorCodes.ParseError, "Missing Content-Length header.");
        continue;
      }

      if (this.buffer.length < bodyStart + length) return;

      const body = this.buffer.subarray(bodyStart, bodyStart + length).toString("utf8");
      this.buffer = this.buffer.subarray(bodyStart + length);

      let message: Partial<RequestMessage>;
      try {
        message = JSON.parse(body) as Partial<RequestMessage>;
      } catch {
        this.respondError(null, ErrorCodes.ParseError, "Invalid JSON.");
        continue;
      }

      void this.dispatch(message);
    }
  }

  private async dispatch(message: Partial<RequestMessage>): Promise<void> {
    if (typeof message.method !== "string") {
      return; // responses to server-initiated requests are not used
    }

    if (message.id === undefined) {
      this.notificationHandlers.get(message.method)?.(message.params as never);
      return;
    }

    const handler = this.requestHandlers.get(message.method);
    if (!handler) {
      this.respondError(message.id, ErrorCodes.MethodNotFound, `Unhandled method ${message.method}.`);
      return;
    }

    try {
      const result = await handler(message.params as never);
      this.write({ jsonrpc: "2.0", id: message.id, result: result ?? null } satisfies ResponseMessage);
    } catch (e) {
      const error = e instanceof ResponseError ? e : new ResponseError(ErrorCodes.InternalError, String((e as Error)?.message ?? e));
      this.respondError(message.id, error.code, error.message);
    }
  }

  private respondError(id: MessageId | null, code: number, message: string): void {
    this.write({ jsonrpc: "2.0", id, error: { code, message } } satisfies ResponseMessage);
  }

  private write(message: RequestMessage | NotificationMessage | ResponseMessage): void {
    const body = JSON.stringify(message);
    this.output.write(`Content-Length: ${Buffer.byteLength(body, "utf8")}${HEADER_DELIMITER}${body}`);
  }
}
