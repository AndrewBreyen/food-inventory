// Reads a local request body without buffering more than the limit. A declared
// Content-Length over the limit is rejected before any body chunks are read.
export const bodyLimit = 100_000;

const tooLarge = () => Object.assign(new Error('Request too large'), { statusCode: 413 });

export function readBody(req, limit = bodyLimit) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers?.['content-length']);
    if (Number.isFinite(declared) && declared > limit) {
      req.resume?.();
      reject(tooLarge());
      return;
    }
    const chunks = [];
    let size = 0;
    let done = false;
    const finish = (error, value) => {
      if (done) return;
      done = true;
      req.off?.('data', onData);
      req.off?.('end', onEnd);
      req.off?.('error', onError);
      if (error) reject(error);
      else resolve(value);
    };
    const onData = chunk => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buffer.length;
      if (size > limit) {
        chunks.length = 0;
        req.resume?.();
        finish(tooLarge());
        return;
      }
      chunks.push(buffer);
    };
    const onEnd = () => finish(null, Buffer.concat(chunks).toString('utf8') || undefined);
    const onError = error => finish(error);
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
  });
}
