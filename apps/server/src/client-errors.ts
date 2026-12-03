import { STATUS_CODES } from 'node:http';
import type { Socket } from 'node:net';

const REASONS: Record<number, string> = {
  400: 'the request could not be read',
  408: 'the request took too long to arrive',
  431: 'request headers exceed their size limit',
};

export function clientErrorHandler(error: Error & { code?: string }, socket: Socket) {
  if (error.code === 'ECONNRESET' || socket.destroyed) return;
  const status =
    error.code === 'ERR_HTTP_REQUEST_TIMEOUT'
      ? 408
      : error.code === 'HPE_HEADER_OVERFLOW'
        ? 431
        : 400;
  const body = JSON.stringify({ error: { code: 'SCHEMA_INVALID', message: REASONS[status] } });
  if (socket.writable)
    socket.write(
      `HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nContent-Length: ${Buffer.byteLength(body)}\r\nContent-Type: application/json; charset=utf-8\r\n\r\n${body}`,
    );
  socket.destroy(error);
}
