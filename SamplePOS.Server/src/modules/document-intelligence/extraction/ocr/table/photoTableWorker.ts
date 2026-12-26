/** Worker-thread entry: keeps OpenCV (synchronous WebAssembly) off the API event loop. */
import { parentPort } from 'worker_threads';
import { extractPhotoTable } from './photoTable.js';

parentPort?.on('message', (msg: { id: number; buffer: Uint8Array }) => {
  void extractPhotoTable(Buffer.from(msg.buffer)).then((out) => parentPort!.postMessage({ id: msg.id, out }));
});
