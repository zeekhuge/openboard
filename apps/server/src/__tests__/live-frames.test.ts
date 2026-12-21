import test from 'node:test';
import assert from 'node:assert/strict';
import { createOpenBoardServer } from '../server.js';
import { SQLiteBoardRepository } from '@openboard/storage';
import { CLIENT_ID_HEADER } from '@openboard/shared';

interface LiveFrame {
  type: string;
  boardId: string;
  metadata?: Record<string, unknown>;
  document?: { schemaVersion: number; records: Record<string, unknown> };
  reason?: string;
  authorId?: string;
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Reads Server-Sent Events from a live board stream and keeps the raw payload
 * of every frame so payload size can be asserted.
 */
class LiveStream {
  private readonly frames: LiveFrame[] = [];
  private readonly rawFrames: string[] = [];
  private buffer = '';
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;

  static async open(url: string, signal: AbortSignal): Promise<LiveStream> {
    const stream = new LiveStream();
    const response = await fetch(url, { signal, headers: { Accept: 'text/event-stream' } });
    assert.equal(response.status, 200);
    const body = response.body;
    assert.ok(body, 'live stream must expose a readable body');
    stream.reader = body.getReader();
    void stream.pump();
    return stream;
  }

  get received(): LiveFrame[] {
    return this.frames;
  }

  rawFor(type: string): string | undefined {
    return this.rawFrames.find((raw) => (JSON.parse(raw) as LiveFrame).type === type);
  }

  async waitFor(
    predicate: (frame: LiveFrame) => boolean,
    timeoutMs = 2000,
  ): Promise<LiveFrame | undefined> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = this.frames.find(predicate);
      if (found) return found;
      await delay(20);
    }
    return undefined;
  }

  private async pump(): Promise<void> {
    const decoder = new TextDecoder();
    try {
      while (this.reader) {
        const { done, value } = await this.reader.read();
        if (done) break;
        this.buffer += decoder.decode(value, { stream: true });

        let boundary = this.buffer.indexOf('\n\n');
        while (boundary !== -1) {
          this.ingest(this.buffer.slice(0, boundary));
          this.buffer = this.buffer.slice(boundary + 2);
          boundary = this.buffer.indexOf('\n\n');
        }
      }
    } catch {
      // The stream was aborted by the client.
    }
  }

  private ingest(chunk: string): void {
    const dataLine = chunk.split('\n').find((line) => line.startsWith('data: '));
    if (!dataLine) return;
    const raw = dataLine.slice('data: '.length);
    this.rawFrames.push(raw);
    this.frames.push(JSON.parse(raw) as LiveFrame);
  }
}

test('Live-update frames - metadata frames stay lean and document frames carry the canvas', async () => {
  const repository = new SQLiteBoardRepository({ dbPath: ':memory:' });
  const server = createOpenBoardServer({ port: 0, repository });
  const info = await server.start(0);
  const abortController = new AbortController();

  try {
    const createRes = await fetch(`${info.url}/api/boards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Lean Frames', description: 'Payload size matters' }),
    });
    assert.equal(createRes.status, 201);
    const board = (await createRes.json()).data;
    const boardId = board.metadata.id;

    const stream = await LiveStream.open(
      `${info.url}/api/boards/${boardId}/live`,
      abortController.signal,
    );
    assert.ok(await stream.waitFor((frame) => frame.type === 'connected'));

    // A board with a several-hundred-shape canvas and a multi-megabyte preview
    const preview = `data:image/svg+xml;utf8,${'<svg>'.repeat(400 * 1024)}`;
    assert.ok(preview.length > 1024 * 1024, 'the board preview must be multi-megabyte');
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
    for (let index = 0; index < 300; index++) {
      records[`shape:shape_${index}`] = {
        typeName: 'shape',
        id: `shape:shape_${index}`,
        type: 'geo',
        x: index,
        y: index,
        props: { geo: 'rectangle', fill: 'solid', color: 'blue' },
      };
    }
    const document = { schemaVersion: 1, records };

    const patchRes = await fetch(`${info.url}/api/boards/${boardId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ document, thumbnail: preview }),
    });
    assert.equal(patchRes.status, 200);
    await patchRes.json();

    // A canvas change emits a document frame carrying the new canvas document
    const documentFrame = await stream.waitFor((frame) => frame.type === 'canvas_updated');
    assert.ok(documentFrame, 'a canvas change must emit a document frame');
    assert.ok(documentFrame.document?.records['shape:shape_0']);
    assert.equal(Object.keys(documentFrame.document?.records ?? {}).length, 302);

    // The metadata frame that accompanies it stays a few hundred bytes
    const metadataFrame = await stream.waitFor((frame) => frame.type === 'board_updated');
    assert.ok(metadataFrame, 'every change emits a metadata frame');
    assert.equal(metadataFrame.metadata?.name, 'Lean Frames');
    assert.equal(metadataFrame.metadata?.description, 'Payload size matters');
    assert.equal(metadataFrame.metadata?.favorite, false);
    assert.ok(metadataFrame.metadata?.updatedAt);
    assert.equal(
      metadataFrame.metadata?.revision,
      1,
      'the metadata frame must carry the revision the canvas document is held at',
    );

    const rawMetadataFrame = stream.rawFor('board_updated');
    assert.ok(rawMetadataFrame);
    assert.ok(
      rawMetadataFrame.length < 512,
      `metadata frame must be a few hundred bytes, got ${rawMetadataFrame.length}`,
    );
    assert.ok(
      !Object.hasOwn(metadataFrame, 'document'),
      'metadata frame must not carry the canvas document',
    );
    assert.ok(
      !Object.hasOwn(metadataFrame, 'thumbnail') && !Object.hasOwn(metadataFrame, 'preview'),
      'metadata frame must not carry the board preview',
    );
    assert.ok(
      !rawMetadataFrame.includes('shape:shape_0'),
      'metadata frame must not carry canvas records',
    );
    assert.ok(!rawMetadataFrame.includes('svg'), 'metadata frame must not carry the board preview');

    // A metadata-only change emits exactly one metadata frame and no document frame
    const framesBeforeRename = stream.received.length;
    const renameRes = await fetch(`${info.url}/api/boards/${boardId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Renamed Over The Wire' }),
    });
    assert.equal(renameRes.status, 200);
    await renameRes.json();

    const renameFrame = await stream.waitFor(
      (frame) => frame.type === 'board_updated' && frame.metadata?.name === 'Renamed Over The Wire',
    );
    assert.ok(renameFrame, 'a metadata-only change must emit a metadata frame');
    assert.equal(
      renameFrame.metadata?.revision,
      1,
      'a metadata-only change must leave the revision alone',
    );

    await delay(300);
    const framesAfterRename = stream.received.slice(framesBeforeRename);
    assert.equal(
      framesAfterRename.filter((frame) => frame.type === 'board_updated').length,
      1,
      'a metadata-only change emits exactly one metadata frame',
    );
    assert.equal(
      framesAfterRename.filter((frame) => frame.type === 'canvas_updated').length,
      0,
      'a metadata-only change must not emit a document frame',
    );

    // The board list and board detail API responses are unaffected by the frame shape
    const detailRes = await fetch(`${info.url}/api/boards/${boardId}`);
    assert.equal(detailRes.status, 200);
    const detail = (await detailRes.json()).data;
    assert.equal(detail.metadata.name, 'Renamed Over The Wire');
    assert.equal(detail.metadata.thumbnail, preview);
    assert.ok(detail.document.records['shape:shape_0']);

    const listRes = await fetch(`${info.url}/api/boards`);
    assert.equal(listRes.status, 200);
    const list = (await listRes.json()).data;
    const summary = list.find((entry: { id: string }) => entry.id === boardId);
    assert.ok(summary);
    assert.equal(summary.name, 'Renamed Over The Wire');
    assert.ok(!Object.hasOwn(summary, 'thumbnail'), 'the board list must carry no preview');
  } finally {
    abortController.abort();
    await server.stop();
    repository.close();
  }
});

test('Live-update frames - name the session that authored the change', async () => {
  const repository = new SQLiteBoardRepository({ dbPath: ':memory:' });
  const server = createOpenBoardServer({ port: 0, repository });
  const info = await server.start(0);
  const abortController = new AbortController();

  try {
    const createRes = await fetch(`${info.url}/api/boards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Authored Frames' }),
    });
    assert.equal(createRes.status, 201);
    const board = (await createRes.json()).data;
    const boardId = board.metadata.id;

    const stream = await LiveStream.open(
      `${info.url}/api/boards/${boardId}/live`,
      abortController.signal,
    );
    assert.ok(await stream.waitFor((frame) => frame.type === 'connected'));

    // A save made by a browser session names that session as the author
    const clientId = 'tab-7f3c9d21';
    const document = {
      schemaVersion: 1,
      records: {
        'document:document': {
          typeName: 'document',
          id: 'document:document',
          name: '',
          meta: {},
          gridSize: 10,
        },
        'page:page': { typeName: 'page', id: 'page:page', name: 'Page 1', index: 'a1', meta: {} },
        'shape:drawn_after_the_snapshot': {
          typeName: 'shape',
          id: 'shape:drawn_after_the_snapshot',
          type: 'geo',
          x: 20,
          y: 20,
          props: { geo: 'rectangle', fill: 'solid', color: 'blue' },
        },
      },
    };

    const patchRes = await fetch(`${info.url}/api/boards/${boardId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', [CLIENT_ID_HEADER]: clientId },
      body: JSON.stringify({ document }),
    });
    assert.equal(patchRes.status, 200);
    await patchRes.json();

    const documentFrame = await stream.waitFor((frame) => frame.type === 'canvas_updated');
    assert.ok(documentFrame, 'a canvas change must emit a document frame');
    assert.equal(
      documentFrame.authorId,
      clientId,
      'the document frame must name the session that authored the change',
    );

    const metadataFrame = await stream.waitFor((frame) => frame.type === 'board_updated');
    assert.ok(metadataFrame, 'every change emits a metadata frame');
    assert.equal(
      metadataFrame.authorId,
      clientId,
      'the metadata frame must name the session that authored the change',
    );

    // The board on disk holds the document the save carried
    const detailRes = await fetch(`${info.url}/api/boards/${boardId}`);
    assert.equal(detailRes.status, 200);
    const detail = (await detailRes.json()).data;
    assert.ok(detail.document.records['shape:drawn_after_the_snapshot']);

    // A change that came from outside a browser session carries no author, so
    // every listener applies it
    const agentRes = await fetch(`${info.url}/api/boards/${boardId}/canvas/shapes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ shapes: [{ id: 'shape:agent_box', x: 40, y: 40 }] }),
    });
    assert.equal(agentRes.status, 201);
    await agentRes.json();

    const agentFrame = await stream.waitFor(
      (frame) =>
        frame.type === 'canvas_updated' && Boolean(frame.document?.records['shape:agent_box']),
    );
    assert.ok(agentFrame, 'a change from outside a browser session must emit a document frame');
    assert.equal(
      agentFrame.authorId,
      undefined,
      'a change from outside a browser session must not name an author',
    );

    const agentMetadataFrame = await stream.waitFor(
      (frame) => frame.type === 'board_updated' && frame.authorId === undefined,
    );
    assert.ok(agentMetadataFrame, 'a change from outside a browser session emits a metadata frame');
  } finally {
    abortController.abort();
    await server.stop();
    repository.close();
  }
});

test('Live-update frames - a preview upload emits no document frame and keeps the preview out of the frame', async () => {
  const repository = new SQLiteBoardRepository({ dbPath: ':memory:' });
  const server = createOpenBoardServer({ port: 0, repository });
  const info = await server.start(0);
  const abortController = new AbortController();

  try {
    const createRes = await fetch(`${info.url}/api/boards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Preview Frames' }),
    });
    assert.equal(createRes.status, 201);
    const board = (await createRes.json()).data;
    const boardId = board.metadata.id;

    const document = {
      schemaVersion: 1,
      records: {
        'document:document': {
          typeName: 'document',
          id: 'document:document',
          name: '',
          meta: {},
          gridSize: 10,
        },
        'page:page': { typeName: 'page', id: 'page:page', name: 'Page 1', index: 'a1', meta: {} },
        'shape:drawn': {
          typeName: 'shape',
          id: 'shape:drawn',
          type: 'geo',
          x: 10,
          y: 10,
          props: { geo: 'rectangle', fill: 'solid', color: 'blue' },
        },
      },
    };

    const saveRes = await fetch(`${info.url}/api/boards/${boardId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ document }),
    });
    assert.equal(saveRes.status, 200);
    await saveRes.json();

    const stream = await LiveStream.open(
      `${info.url}/api/boards/${boardId}/live`,
      abortController.signal,
    );
    assert.ok(await stream.waitFor((frame) => frame.type === 'connected'));

    const preview = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10" /></svg>';
    const framesBeforePreview = stream.received.length;

    const previewRes = await fetch(`${info.url}/api/boards/${boardId}/thumbnail`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ thumbnail: preview }),
    });
    assert.equal(previewRes.status, 200);
    await previewRes.json();

    await delay(300);
    const framesAfterPreview = stream.received.slice(framesBeforePreview);

    assert.equal(
      framesAfterPreview.filter((frame) => frame.type === 'canvas_updated').length,
      0,
      'a preview upload must not emit a document frame',
    );
    assert.equal(
      framesAfterPreview.filter((frame) => frame.type === 'board_updated').length,
      1,
      'a preview upload emits exactly one metadata frame',
    );

    const rawMetadataFrame = stream.rawFor('board_updated');
    assert.ok(rawMetadataFrame);
    assert.ok(
      !rawMetadataFrame.includes('svg'),
      'a live-update frame must not carry the board preview',
    );
    assert.ok(
      !Object.hasOwn(framesAfterPreview[0] ?? {}, 'thumbnail') &&
        !Object.hasOwn(framesAfterPreview[0] ?? {}, 'preview'),
      'a live-update frame must not carry the board preview',
    );
  } finally {
    abortController.abort();
    await server.stop();
    repository.close();
  }
});
