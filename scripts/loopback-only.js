// Preloaded only by npm test. The HTTP integration tests need a local socket;
// an accidental live client call must fail the suite even if it handles errors.
import { Socket } from 'node:net';

const connect = Socket.prototype.connect;
Socket.prototype.connect = function (...args) {
  const input = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = typeof input === 'object' ? input?.host : args[1];
  if (host !== '127.0.0.1' && host !== '::1') {
    process.exitCode = 1;
    throw Error('Tests only permit literal loopback connections');
  }
  return connect.apply(this, args);
};
