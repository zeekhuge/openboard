import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import { createOpenBoardServer } from '../server.js';
import { SQLiteBoardRepository } from '@openboard/storage';

interface RawResponse {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

interface EventStream {
  headers: http.IncomingHttpHeaders;
  frames: string[];
  rawBytes: Buffer[];
  close: () => void;
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Fetches a URL with node:http so the test measures the bytes on the wire.
 *
 * `fetch` decodes the response before the test ever sees it, which would hide
 * the size the client actually pays for.
 */
function fetchRaw(url: string, headers: Record<string, string> = {}): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const request = http.get(url, { headers }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () => {
        resolve({
          statusCode: response.statusCode ?? 0,
          headers: response.headers,
          body: Buffer.concat(chunks),
        });
      });
      response.on('error', reject);
    });
    request.on('error', reject);
  });
}

/**
 * Opens an event stream with node:http, decoding the frames only when the
 * server encoded the stream.
 */
function openEventStream(url: string, headers: Record<string, string> = {}): Promise<EventStream> {
  return new Promise((resolve, reject) => {
    const request = http.get(url, { headers }, (response) => {
      const frames: string[] = [];
      const rawBytes: Buffer[] = [];
      let buffer = '';

      response.on('data', (chunk: Buffer) => rawBytes.push(chunk));

      const decoded =
        response.headers['content-encoding'] === 'gzip'
          ? response.pipe(zlib.createGunzip())
          : response;

      decoded.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('utf8');
        let boundary = buffer.indexOf('\n\n');
        while (boundary !== -1) {
          frames.push(buffer.slice(0, boundary));
          buffer = buffer.slice(boundary + 2);
          boundary = buffer.indexOf('\n\n');
        }
      });

      resolve({
        headers: response.headers,
        frames,
        rawBytes,
        close: () => request.destroy(),
      });
    });
    request.on('error', reject);
  });
}

async function waitForFrame(
  stream: EventStream,
  predicate: (frame: string) => boolean,
  timeoutMs = 2000,
): Promise<string | undefined> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = stream.frames.find(predicate);
    if (found) return found;
    await delay(20);
  }
  return undefined;
}

/**
 * A canvas document holding several hundred shapes, as a client would send it.
 */
function boardDocument(shapeCount: number): {
  schemaVersion: number;
  records: Record<string, unknown>;
} {
  const records: Record<string, unknown> = {
    'document:document': {
      typeName: 'document',
      id: 'document:document',
      name: '',
      meta: {},
      gridSize: 10,
    },
    'page:page': { typeName: 'page', id: 'page:page', name: 'Page 1', index: 'a1', meta: {} },
  };
  for (let index = 0; index < shapeCount; index++) {
    records[`shape:shape_${index}`] = {
      typeName: 'shape',
      id: `shape:shape_${index}`,
      type: 'geo',
      x: index * 3,
      y: index * 2,
      rotation: 0,
      index: `a${index}`,
      parentId: 'page:page',
      props: {
        geo: 'rectangle',
        fill: 'solid',
        color: `hsl(${(index * 7) % 360}, 70%, 60%)`,
        labelColor: `hsl(${(index * 7) % 360}, 70%, 40%)`,
        size: 'm',
        font: 'sans',
        text: `Shape number ${index}`,
        align: 'middle',
        verticalAlign: 'middle',
        grow: 0,
        w: 120,
        h: 80,
        scale: 1,
        points: {
          a1: { x: 0, y: 0, z: 0.5 },
          a2: { x: 120, y: 0, z: 0.5 },
          a3: { x: 120, y: 80, z: 0.5 },
          a4: { x: 0, y: 80, z: 0.5 },
        },
      },
    };
  }
  return { schemaVersion: 1, records };
}

/**
 * Starts a server holding one board with a saved canvas document.
 */
async function startServerWithSavedDocument(shapeCount: number): Promise<{
  api: string;
  boardId: string;
  stop: () => Promise<void>;
}> {
  const repository = new SQLiteBoardRepository({ dbPath: ':memory:' });
  const server = createOpenBoardServer({ port: 0, repository });
  const info = await server.start(0);

  const createRes = await fetch(`${info.url}/api/boards`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Compressed' }),
  });
  assert.equal(createRes.status, 201);
  const board = (await createRes.json()).data;

  const saveRes = await fetch(`${info.url}/api/boards/${board.metadata.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ document: boardDocument(shapeCount) }),
  });
  assert.equal(saveRes.status, 200);
  await saveRes.json();

  return {
    api: info.url,
    boardId: board.metadata.id,
    stop: async () => {
      await server.stop();
      repository.close();
    },
  };
}

test('API responses are compressed when the client accepts an encoded response', async () => {
  const { api, boardId, stop } = await startServerWithSavedDocument(300);

  try {
    const encoded = await fetchRaw(`${api}/api/boards/${boardId}`, { 'Accept-Encoding': 'gzip' });
    assert.equal(encoded.statusCode, 200);
    assert.equal(encoded.headers['content-encoding'], 'gzip');

    const decoded = JSON.parse(zlib.gunzipSync(encoded.body).toString('utf8'));
    assert.equal(decoded.data.metadata.id, boardId);
    assert.equal(Object.keys(decoded.data.document.records).length, 302);
  } finally {
    await stop();
  }
});

test('A board document response is meaningfully smaller when encoded', async () => {
  const { api, boardId, stop } = await startServerWithSavedDocument(300);

  try {
    const plain = await fetchRaw(`${api}/api/boards/${boardId}`, { 'Accept-Encoding': 'identity' });
    const encoded = await fetchRaw(`${api}/api/boards/${boardId}`, { 'Accept-Encoding': 'gzip' });

    assert.equal(plain.headers['content-encoding'], undefined);
    assert.equal(encoded.headers['content-encoding'], 'gzip');
    assert.ok(
      plain.body.length > 100 * 1024,
      `the board document must be a substantial response, got ${plain.body.length} bytes`,
    );
    assert.ok(
      encoded.body.length * 2 < plain.body.length,
      `the encoded board document must be at least twice as small, got ${encoded.body.length} against ${plain.body.length} bytes`,
    );
  } finally {
    await stop();
  }
});

test('Responses to clients that do not accept an encoded response are unchanged', async () => {
  const { api, boardId, stop } = await startServerWithSavedDocument(300);

  try {
    const plain = await fetchRaw(`${api}/api/boards/${boardId}`);
    assert.equal(plain.statusCode, 200);
    assert.equal(plain.headers['content-encoding'], undefined);
    assert.equal(plain.headers['content-length'], String(plain.body.length));
    assert.equal(
      plain.headers['vary'],
      'Accept-Encoding',
      'a cache must not hand an encoded body to a client that cannot read it',
    );

    const encoded = await fetchRaw(`${api}/api/boards/${boardId}`, { 'Accept-Encoding': 'gzip' });
    assert.deepEqual(
      zlib.gunzipSync(encoded.body),
      plain.body,
      'the plain response must carry the same bytes as the encoded one',
    );
  } finally {
    await stop();
  }
});

test('Live-update frames are compressed and decode back to the same frames', async () => {
  const { api, boardId, stop } = await startServerWithSavedDocument(300);

  const compressedStream = await openEventStream(`${api}/api/boards/${boardId}/live`, {
    'Accept-Encoding': 'gzip',
  });
  const plainStream = await openEventStream(`${api}/api/boards/${boardId}/live`);

  try {
    assert.equal(compressedStream.headers['content-encoding'], 'gzip');
    assert.equal(compressedStream.headers['content-type'], 'text/event-stream');
    assert.equal(compressedStream.headers['cache-control'], 'no-cache, no-transform');
    assert.equal(plainStream.headers['content-encoding'], undefined);

    // The connection frame only reaches the client when the compressed stream
    // is flushed, so receiving it proves the frames are not held back.
    const connectedFrame = await waitForFrame(compressedStream, (frame) =>
      frame.includes('connected'),
    );
    assert.ok(connectedFrame, 'the connection frame must reach the client');

    const document = boardDocument(4);
    const saveRes = await fetch(`${api}/api/boards/${boardId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ document }),
    });
    assert.equal(saveRes.status, 200);
    await saveRes.json();

    const compressedFrame = await waitForFrame(compressedStream, (frame) =>
      frame.includes('canvas_updated'),
    );
    const plainFrame = await waitForFrame(plainStream, (frame) =>
      frame.includes('canvas_updated'),
    );
    assert.ok(compressedFrame, 'the compressed stream must carry the document frame');
    assert.ok(plainFrame, 'the plain stream must carry the document frame');

    const framePayload = (frame: string): unknown =>
      JSON.parse(frame.slice('data: '.length)) as unknown;
    assert.deepEqual(
      framePayload(compressedFrame),
      framePayload(plainFrame),
      'the compressed stream must decode back to the same frame',
    );
    assert.equal(
      (framePayload(compressedFrame) as { type: string }).type,
      'canvas_updated',
    );

    const rawText = Buffer.concat(compressedStream.rawBytes).toString('utf8');
    assert.ok(
      !rawText.includes('canvas_updated'),
      'the frames must travel encoded rather than as plain text',
    );
  } finally {
    compressedStream.close();
    plainStream.close();
    await stop();
  }
});
