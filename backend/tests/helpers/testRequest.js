import http from 'node:http';
import { PassThrough } from 'node:stream';

/**
 * Socket-free HTTP request dispatcher for Express apps so tests run cleanly in sandboxed environments
 * without binding local TCP ports.
 */
export function requestApp(app) {
  function buildChain(method, url) {
    const headers = {};
    let bodyPayload = undefined;
    let isMultipart = false;

    const chain = {
      set(key, value) {
        headers[key.toLowerCase()] = value;
        return chain;
      },
      send(data) {
        bodyPayload = data;
        return chain;
      },
      attach(fieldName, bufferOrString, filename = 'upload.csv') {
        isMultipart = true;
        const boundary = '----KgdTestBoundary7MA4YWxkTrZu0gW';
        const buf = Buffer.isBuffer(bufferOrString)
          ? bufferOrString
          : Buffer.from(String(bufferOrString), 'utf8');
        const headerPart = Buffer.from(
          `--${boundary}\r\n` +
            `Content-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\n` +
            `Content-Type: text/csv\r\n\r\n`,
          'utf8'
        );
        const footerPart = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
        bodyPayload = Buffer.concat([headerPart, buf, footerPart]);
        headers['content-type'] = `multipart/form-data; boundary=${boundary}`;
        headers['content-length'] = String(bodyPayload.length);
        return chain;
      },
      then(resolve, reject) {
        return dispatch().then(resolve, reject);
      },
    };

    async function dispatch() {
      let rawBuffer = Buffer.alloc(0);
      if (isMultipart && Buffer.isBuffer(bodyPayload)) {
        rawBuffer = bodyPayload;
      } else if (bodyPayload !== undefined) {
        const jsonStr = typeof bodyPayload === 'string' ? bodyPayload : JSON.stringify(bodyPayload);
        rawBuffer = Buffer.from(jsonStr, 'utf8');
        if (!headers['content-type']) {
          headers['content-type'] = 'application/json';
        }
        headers['content-length'] = String(rawBuffer.length);
      }

      const socket = new PassThrough();
      socket.remoteAddress = '127.0.0.1';

      const req = new http.IncomingMessage(socket);
      req.method = method.toUpperCase();
      req.url = url;
      req.originalUrl = url;
      req.headers = headers;
      if (rawBuffer.length > 0) {
        req.push(rawBuffer);
      }
      req.push(null);

      const res = new http.ServerResponse(req);
      const chunks = [];
      res.assignSocket(socket);
      const origWrite = res.write.bind(res);
      const origEnd = res.end.bind(res);

      return await new Promise((resolve, reject) => {
        res.write = (chunk, encoding, cb) => {
          if (chunk) {
            chunks.push(
              Buffer.isBuffer(chunk)
                ? chunk
                : Buffer.from(String(chunk), typeof encoding === 'string' ? encoding : 'utf8')
            );
          }
          return origWrite(chunk, encoding, cb);
        };

        res.end = (chunk, encoding, cb) => {
          if (chunk && typeof chunk !== 'function') {
            chunks.push(
              Buffer.isBuffer(chunk)
                ? chunk
                : Buffer.from(String(chunk), typeof encoding === 'string' ? encoding : 'utf8')
            );
          }
          const ret = origEnd(chunk, encoding, cb);
          const text = Buffer.concat(chunks).toString('utf8');
          const responseHeaders = res.getHeaders();
          let body = {};
          const ct = String(responseHeaders['content-type'] || '');
          if (ct.includes('application/json') && text) {
            try {
              body = JSON.parse(text);
            } catch {
              body = text;
            }
          } else {
            body = text;
          }
          resolve({
            status: res.statusCode,
            headers: responseHeaders,
            text,
            body,
          });
          return ret;
        };

        app.handle(req, res, (err) => {
          if (err) reject(err);
        });
      });
    }

    return chain;
  }

  return {
    get: (url) => buildChain('GET', url),
    post: (url) => buildChain('POST', url),
    patch: (url) => buildChain('PATCH', url),
    put: (url) => buildChain('PUT', url),
    delete: (url) => buildChain('DELETE', url),
  };
}
