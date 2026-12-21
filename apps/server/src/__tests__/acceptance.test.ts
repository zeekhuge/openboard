import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createOpenBoardServer } from '../server.js';
import { SQLiteBoardRepository } from '@openboard/storage';
import { CanvasService } from '@openboard/core';
import { OpenBoardMcpServer } from '@openboard/mcp';

/**
 * A canvas document holding a single shape, as a client would send it.
 */
function documentWith(shapeId: string): {
  schemaVersion: number;
  records: Record<string, unknown>;
} {
  return {
    schemaVersion: 1,
    records: {
      [shapeId]: {
        id: shapeId,
        typeName: 'shape',
        type: 'geo',
        x: 10,
        y: 10,
        props: { geo: 'rectangle', text: shapeId },
      },
    },
  };
}

test('Phase 4 Complete Acceptance Workflow - 24-Step Lifecycle & Persistence Across Restarts', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openboard-acceptance-'));
  const dbPath = path.join(tmpDir, 'acceptance.db');

  try {
    // 1. Start OpenBoard Server (Instance 1)
    let repository = new SQLiteBoardRepository({ dbPath });
    let server = createOpenBoardServer({ port: 0, repository });
    let info = await server.start(0);

    const api = info.url;

    // 2. Dashboard opens (Health check & initial empty boards list)
    const healthRes = await fetch(`${api}/api/health`);
    assert.equal(healthRes.status, 200);
    const initialBoardsRes = await fetch(`${api}/api/boards`);
    const initialBoardsJson = await initialBoardsRes.json();
    assert.equal(initialBoardsJson.data.length, 0);

    // 3. Create: "SaaS Architecture"
    const create1 = await fetch(`${api}/api/boards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'SaaS Architecture', description: 'System overview' }),
    });
    assert.equal(create1.status, 201);
    const board1 = (await create1.json()).data;
    assert.equal(board1.metadata.name, 'SaaS Architecture');
    const board1Id = board1.metadata.id;

    // 4. Create: "Payments"
    const create2 = await fetch(`${api}/api/boards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Payments', description: 'Stripe & crypto integration' }),
    });
    assert.equal(create2.status, 201);
    const board2 = (await create2.json()).data;
    assert.equal(board2.metadata.name, 'Payments');
    const board2Id = board2.metadata.id;

    // 5. Create: "AgentOnboard"
    const create3 = await fetch(`${api}/api/boards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'AgentOnboard', description: 'MCP agent protocol specs' }),
    });
    assert.equal(create3.status, 201);
    const board3 = (await create3.json()).data;
    assert.equal(board3.metadata.name, 'AgentOnboard');
    const board3Id = board3.metadata.id;

    // 6. Open SaaS Architecture
    const get1 = await fetch(`${api}/api/boards/${board1Id}`);
    assert.equal(get1.status, 200);
    const fetched1 = (await get1.json()).data;
    assert.equal(fetched1.metadata.name, 'SaaS Architecture');

    // 7. Draw content (Add shapes & SVG thumbnail)
    const mockSvgThumbnail =
      'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%20100%20100%22%3E%3Crect%20width%3D%22100%22%20height%3D%22100%22%20fill%3D%22blue%22%2F%3E%3C%2Fsvg%3E';

    const patchCanvas = await fetch(`${api}/api/boards/${board1Id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        thumbnail: mockSvgThumbnail,
        document: {
          schemaVersion: 1,
          records: {
            'shape:box1': {
              id: 'shape:box1',
              typeName: 'shape',
              type: 'geo',
              x: 100,
              y: 100,
              props: { geo: 'rectangle', text: 'Auth Service' },
            },
          },
        },
      }),
    });
    assert.equal(patchCanvas.status, 200);

    // 8. Return to dashboard (Fetch all boards)
    const listAfterDraw = await fetch(`${api}/api/boards`);
    const listAfterDrawJson = await listAfterDraw.json();
    assert.equal(listAfterDrawJson.data.length, 3);

    // 9. Verify the board is listed without its preview, and with its timestamp
    const updatedBoard1 = listAfterDrawJson.data.find((b: any) => b.id === board1Id);
    assert.ok(updatedBoard1);
    assert.ok(!Object.hasOwn(updatedBoard1, 'thumbnail'), 'the board list must carry no preview');
    assert.ok(new Date(updatedBoard1.updatedAt).getTime() > 0);

    // 10. Favorite SaaS Architecture
    const favRes = await fetch(`${api}/api/boards/${board1Id}/favorite`, { method: 'POST' });
    assert.equal(favRes.status, 200);
    const favJson = await favRes.json();
    assert.equal(favJson.data.metadata.favorite, true);

    // 11. Open Favorites
    const favListRes = await fetch(`${api}/api/boards?filter=favorites`);
    assert.equal(favListRes.status, 200);
    const favListJson = await favListRes.json();

    // 12. Verify it appears
    assert.equal(favListJson.data.length, 1);
    assert.equal(favListJson.data[0].id, board1Id);
    assert.equal(favListJson.data[0].name, 'SaaS Architecture');

    // 13. Search "Payments"
    const searchRes = await fetch(`${api}/api/boards?q=Payments`);
    assert.equal(searchRes.status, 200);
    const searchJson = await searchRes.json();

    // 14. Verify search works
    assert.equal(searchJson.data.length, 1);
    assert.equal(searchJson.data[0].id, board2Id);
    assert.equal(searchJson.data[0].name, 'Payments');

    // 15. Duplicate Payments
    const dupRes = await fetch(`${api}/api/boards/${board2Id}/duplicate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Payments Copy' }),
    });
    assert.equal(dupRes.status, 201);
    const dupBoard = (await dupRes.json()).data;
    assert.notEqual(dupBoard.metadata.id, board2Id);
    assert.equal(dupBoard.metadata.name, 'Payments Copy');
    const dupBoardId = dupBoard.metadata.id;

    // 16. Rename duplicate: "Payments V2"
    const renameRes = await fetch(`${api}/api/boards/${dupBoardId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Payments V2' }),
    });
    assert.equal(renameRes.status, 200);
    assert.equal((await renameRes.json()).data.metadata.name, 'Payments V2');

    // 17. Delete Payments (Move to trash)
    const delRes = await fetch(`${api}/api/boards/${board2Id}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);

    // 18. Open Trash
    const trashRes = await fetch(`${api}/api/boards?filter=trash`);
    assert.equal(trashRes.status, 200);
    const trashJson = await trashRes.json();
    assert.equal(trashJson.data.length, 1);
    assert.equal(trashJson.data[0].id, board2Id);

    // 19. Restore Payments
    const restoreRes = await fetch(`${api}/api/boards/${board2Id}/restore`, { method: 'POST' });
    assert.equal(restoreRes.status, 200);

    // 20. Verify Payments returns to normal listing
    const allAfterRestore = await fetch(`${api}/api/boards`);
    const allAfterRestoreJson = await allAfterRestore.json();
    assert.equal(allAfterRestoreJson.data.length, 4); // SaaS Architecture, Payments, AgentOnboard, Payments V2
    assert.ok(
      allAfterRestoreJson.data.some((b: any) => b.id === board2Id && b.name === 'Payments'),
    );

    // 21. Delete Payments again
    const del2 = await fetch(`${api}/api/boards/${board2Id}`, { method: 'DELETE' });
    assert.equal(del2.status, 200);

    // 22. Permanently delete it
    const permDel = await fetch(`${api}/api/boards/${board2Id}/permanent`, { method: 'DELETE' });
    assert.equal(permDel.status, 200);

    const trashAfterPerm = await fetch(`${api}/api/boards?filter=trash`);
    assert.equal((await trashAfterPerm.json()).data.length, 0);

    // 23. Restart OpenBoard
    await server.stop();
    repository.close();

    // Re-instantiate from persistent database file
    repository = new SQLiteBoardRepository({ dbPath });
    server = createOpenBoardServer({ port: 0, repository });
    info = await server.start(0);

    // 24. Verify all persisted boards remain correct after restart
    const postRestartList = await fetch(`${info.url}/api/boards`);
    const postRestartJson = await postRestartList.json();

    // Should contain: SaaS Architecture, AgentOnboard, Payments V2
    assert.equal(postRestartJson.data.length, 3);

    const saas = postRestartJson.data.find((b: any) => b.id === board1Id);
    assert.ok(saas);
    assert.equal(saas.name, 'SaaS Architecture');
    assert.equal(saas.favorite, true);
    assert.ok(!Object.hasOwn(saas, 'thumbnail'), 'the board list must carry no preview');

    // The preview itself survived the restart
    const saasDetail = (await (await fetch(`${info.url}/api/boards/${board1Id}`)).json()).data;
    assert.equal(saasDetail.metadata.thumbnail, mockSvgThumbnail);

    const agent = postRestartJson.data.find((b: any) => b.id === board3Id);
    assert.ok(agent);
    assert.equal(agent.name, 'AgentOnboard');

    const paymentsV2 = postRestartJson.data.find((b: any) => b.id === dupBoardId);
    assert.ok(paymentsV2);
    assert.equal(paymentsV2.name, 'Payments V2');

    // Verify MCP tool calls against this restarted database
    const boardService = server.getBoardService();
    const canvasService = new CanvasService(boardService);
    const mcpServer = new OpenBoardMcpServer(boardService, canvasService);

    const mcpList = await mcpServer.handleToolCall('list_boards', { favoritesOnly: true });
    const mcpFavs = JSON.parse(mcpList.content[0]?.text || '[]');
    assert.equal(mcpFavs.length, 1);
    assert.equal(mcpFavs[0].name, 'SaaS Architecture');

    await server.stop();
    repository.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Document revisions - a write based on a stale revision is refused and the board keeps the newer document', async () => {
  const repository = new SQLiteBoardRepository({ dbPath: ':memory:' });
  const server = createOpenBoardServer({ port: 0, repository });
  const info = await server.start(0);
  const api = info.url;

  try {
    const createRes = await fetch(`${api}/api/boards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Revisions' }),
    });
    assert.equal(createRes.status, 201);
    const board = (await createRes.json()).data;
    const boardId = board.metadata.id;
    assert.equal(board.metadata.revision, 0, 'a new board starts at revision 0');

    // A write that declares the current revision is applied, and the revision rises
    const appliedRes = await fetch(`${api}/api/boards/${boardId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ document: documentWith('shape:first'), revision: 0 }),
    });
    assert.equal(appliedRes.status, 200);
    const applied = (await appliedRes.json()).data;
    assert.equal(applied.metadata.revision, 1);
    assert.ok(applied.document.records['shape:first']);

    // A metadata-only update leaves the revision alone, even on a stale revision
    const renameRes = await fetch(`${api}/api/boards/${boardId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Renamed', revision: 0 }),
    });
    assert.equal(renameRes.status, 200, 'a rename must never be refused as a conflict');
    const renamed = (await renameRes.json()).data;
    assert.equal(renamed.metadata.name, 'Renamed');
    assert.equal(renamed.metadata.revision, 1);

    // A write that declares no revision is applied as it is
    const withoutRevisionRes = await fetch(`${api}/api/boards/${boardId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ document: documentWith('shape:second') }),
    });
    assert.equal(withoutRevisionRes.status, 200);
    assert.equal((await withoutRevisionRes.json()).data.metadata.revision, 2);

    // Two overlapping writes based on the same revision: the second one is refused
    const newerRes = await fetch(`${api}/api/boards/${boardId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ document: documentWith('shape:newer'), revision: 2 }),
    });
    assert.equal(newerRes.status, 200);
    assert.equal((await newerRes.json()).data.metadata.revision, 3);

    const staleRes = await fetch(`${api}/api/boards/${boardId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ document: documentWith('shape:older'), revision: 2 }),
    });
    assert.equal(staleRes.status, 409, 'a write based on a stale revision must be refused');

    const conflict = await staleRes.json();
    assert.equal(conflict.error.code, 'REVISION_CONFLICT');
    assert.equal(
      conflict.error.details.board.metadata.revision,
      3,
      'the conflict must carry the revision the board is held at',
    );
    assert.ok(
      conflict.error.details.board.document.records['shape:newer'],
      'the conflict must carry the document the board is held at',
    );

    // The board on disk still holds the newer document
    const storedRes = await fetch(`${api}/api/boards/${boardId}`);
    assert.equal(storedRes.status, 200);
    const stored = (await storedRes.json()).data;
    assert.equal(stored.metadata.revision, 3);
    assert.ok(stored.document.records['shape:newer']);
    assert.ok(
      !stored.document.records['shape:older'],
      'the refused document must not reach the board',
    );
  } finally {
    await server.stop();
    repository.close();
  }
});

test('Board previews - a preview upload leaves the canvas document and its revision alone', async () => {
  const repository = new SQLiteBoardRepository({ dbPath: ':memory:' });
  const server = createOpenBoardServer({ port: 0, repository });
  const info = await server.start(0);
  const api = info.url;

  try {
    const createRes = await fetch(`${api}/api/boards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Previews' }),
    });
    assert.equal(createRes.status, 201);
    const board = (await createRes.json()).data;
    const boardId = board.metadata.id;

    const saveRes = await fetch(`${api}/api/boards/${boardId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ document: documentWith('shape:first') }),
    });
    assert.equal(saveRes.status, 200);
    const saved = (await saveRes.json()).data;
    assert.equal(saved.metadata.revision, 1);

    // The preview is uploaded on its own, as raw SVG
    const preview =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" /></svg>';
    const previewRes = await fetch(`${api}/api/boards/${boardId}/thumbnail`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ thumbnail: preview }),
    });
    assert.equal(previewRes.status, 200);
    const previewBody = (await previewRes.json()).data;
    assert.equal(previewBody.metadata.thumbnail, preview);
    assert.equal(
      previewBody.metadata.revision,
      1,
      'a preview upload must leave the revision alone',
    );
    assert.equal(
      previewBody.metadata.updatedAt,
      saved.metadata.updatedAt,
      'a preview upload must leave the board timestamp alone',
    );

    // The board on disk still holds the canvas document it held before
    const detailRes = await fetch(`${api}/api/boards/${boardId}`);
    assert.equal(detailRes.status, 200);
    const detail = (await detailRes.json()).data;
    assert.equal(detail.metadata.thumbnail, preview, 'the preview must be stored');
    assert.equal(detail.metadata.revision, 1, 'a preview upload must leave the revision alone');
    assert.ok(detail.document.records['shape:first'], 'the canvas document must survive');
    assert.equal(
      detail.metadata.updatedAt,
      saved.metadata.updatedAt,
      'a preview upload must leave the board timestamp alone',
    );

    // The dashboard fetches the preview on its own, board by board
    const listRes = await fetch(`${api}/api/boards`);
    assert.equal(listRes.status, 200);
    const list = (await listRes.json()).data;
    const summary = list.find((entry: { id: string }) => entry.id === boardId);
    assert.ok(summary);
    assert.ok(!Object.hasOwn(summary, 'thumbnail'), 'the board list must carry no preview');

    const thumbnailRes = await fetch(`${api}/api/boards/${boardId}/thumbnail`);
    assert.equal(thumbnailRes.status, 200);
    const thumbnail = (await thumbnailRes.json()).data;
    assert.equal(thumbnail.thumbnail, preview, 'the preview must be fetched on its own');
  } finally {
    await server.stop();
    repository.close();
  }
});

test('Dashboard previews - the board list carries no preview and each preview is fetched on its own', async () => {
  const repository = new SQLiteBoardRepository({ dbPath: ':memory:' });
  const server = createOpenBoardServer({ port: 0, repository });
  const info = await server.start(0);
  const api = info.url;

  const preview = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10" /></svg>';

  try {
    const createRes = await fetch(`${api}/api/boards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'With Preview', description: 'Has a preview' }),
    });
    assert.equal(createRes.status, 201);
    const withPreview = (await createRes.json()).data;
    const withPreviewId = withPreview.metadata.id;

    const bareRes = await fetch(`${api}/api/boards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Without Preview' }),
    });
    assert.equal(bareRes.status, 201);
    const withoutPreview = (await bareRes.json()).data;
    const withoutPreviewId = withoutPreview.metadata.id;

    const previewRes = await fetch(`${api}/api/boards/${withPreviewId}/thumbnail`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ thumbnail: preview }),
    });
    assert.equal(previewRes.status, 200);

    // The list carries no preview, but everything a card needs to draw itself
    const listRes = await fetch(`${api}/api/boards`);
    assert.equal(listRes.status, 200);
    const list = (await listRes.json()).data;
    assert.equal(list.length, 2);

    for (const summary of list) {
      assert.ok(!Object.hasOwn(summary, 'thumbnail'), 'the board list must carry no preview');
      assert.equal(typeof summary.id, 'string');
      assert.equal(typeof summary.name, 'string');
      assert.equal(typeof summary.favorite, 'boolean');
      assert.equal(typeof summary.updatedAt, 'string');
      assert.ok(!Number.isNaN(new Date(summary.updatedAt).getTime()));
    }

    const listed = list.find((entry: { id: string }) => entry.id === withPreviewId);
    assert.ok(listed);
    assert.equal(listed.name, 'With Preview');
    assert.equal(listed.description, 'Has a preview');
    assert.equal(listed.favorite, false);

    // A card asks the server for the preview of the board it draws
    const fetchedRes = await fetch(`${api}/api/boards/${withPreviewId}/thumbnail`);
    assert.equal(fetchedRes.status, 200);
    const fetched = (await fetchedRes.json()).data;
    assert.equal(fetched.thumbnail, preview);

    // A board without a preview answers with nothing, so its card keeps its placeholder
    const bareRes2 = await fetch(`${api}/api/boards/${withoutPreviewId}/thumbnail`);
    assert.equal(bareRes2.status, 200);
    const bare = (await bareRes2.json()).data;
    assert.equal(bare.thumbnail, null);

    // A board that does not exist is still a missing board
    const missingRes = await fetch(`${api}/api/boards/does-not-exist/thumbnail`);
    assert.equal(missingRes.status, 404);

    // The board detail keeps its preview
    const detailRes = await fetch(`${api}/api/boards/${withPreviewId}`);
    assert.equal(detailRes.status, 200);
    const detail = (await detailRes.json()).data;
    assert.equal(detail.metadata.thumbnail, preview, 'the board detail must keep its preview');
  } finally {
    await server.stop();
    repository.close();
  }
});

test('Document revisions - a write that predates an agent write is refused and the agent shapes survive', async () => {
  const repository = new SQLiteBoardRepository({ dbPath: ':memory:' });
  const server = createOpenBoardServer({ port: 0, repository });
  const info = await server.start(0);
  const api = info.url;

  try {
    const createRes = await fetch(`${api}/api/boards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Agent Writes' }),
    });
    assert.equal(createRes.status, 201);
    const board = (await createRes.json()).data;
    const boardId = board.metadata.id;
    const baseRevision = board.metadata.revision;

    // An AI agent adds a shape through the canvas API
    const agentRes = await fetch(`${api}/api/boards/${boardId}/canvas/shapes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ shapes: [{ id: 'shape:agent', x: 40, y: 40 }] }),
    });
    assert.equal(agentRes.status, 201);

    // The author's write, captured before the agent's, arrives late
    const lateRes = await fetch(`${api}/api/boards/${boardId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ document: documentWith('shape:author'), revision: baseRevision }),
    });
    assert.equal(lateRes.status, 409, 'a write that predates the agent write must be refused');

    const conflict = await lateRes.json();
    assert.equal(conflict.error.code, 'REVISION_CONFLICT');
    assert.ok(
      conflict.error.details.board.document.records['shape:agent'],
      "the agent's shapes must survive the conflict",
    );

    // The board on disk holds the agent's shapes
    const storedRes = await fetch(`${api}/api/boards/${boardId}`);
    assert.equal(storedRes.status, 200);
    const stored = (await storedRes.json()).data;
    assert.ok(stored.document.records['shape:agent']);
    assert.equal(stored.metadata.revision, baseRevision + 1);
  } finally {
    await server.stop();
    repository.close();
  }
});
