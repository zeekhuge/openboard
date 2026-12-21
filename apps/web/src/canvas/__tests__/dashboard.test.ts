import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BoardSummary } from '@openboard/shared';
import { BoardCard, formatRelativeTime } from '../../components/BoardCard.js';
import { BoardThumbnail } from '../../components/BoardThumbnail.js';
import { toThumbnailImageSource } from '../../components/boardThumbnail.js';
import { boardThumbnailCache } from '../../api/boardThumbnailCache.js';

const PREVIEW = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10" /></svg>';

test('formatRelativeTime formats timestamps cleanly and deterministically', () => {
  const now = new Date();

  // Just now (< 60s)
  const justNow = new Date(now.getTime() - 10 * 1000).toISOString();
  assert.equal(formatRelativeTime(justNow), 'Just now');

  // 5m ago
  const fiveMinAgo = new Date(now.getTime() - 5 * 60 * 1000).toISOString();
  assert.equal(formatRelativeTime(fiveMinAgo), '5m ago');

  // 2h ago
  const twoHoursAgo = new Date(now.getTime() - 2 * 60 * 60 * 1000).toISOString();
  assert.equal(formatRelativeTime(twoHoursAgo), '2h ago');

  // Yesterday (1 day ago)
  const yesterday = new Date(now.getTime() - 25 * 60 * 60 * 1000).toISOString();
  assert.equal(formatRelativeTime(yesterday), 'Yesterday');

  // 3d ago
  const threeDaysAgo = new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000).toISOString();
  assert.equal(formatRelativeTime(threeDaysAgo), '3d ago');

  // Invalid date fallback
  assert.equal(formatRelativeTime('invalid-date'), 'Recently');
});

/**
 * Renders a board card the way the dashboard does.
 */
function renderCard(boardId = 'board-1'): string {
  const board: BoardSummary = {
    id: boardId,
    name: 'Preview Board',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    favorite: false,
  };

  return renderToStaticMarkup(
    React.createElement(BoardCard, {
      board,
      onOpen: () => {},
      onRename: () => {},
      onDuplicate: () => {},
      onToggleFavorite: () => {},
      onDelete: () => {},
    }),
  );
}

/**
 * Answers the preview request of the dashboard with the given preview.
 */
function stubPreview(preview: string | null): () => void {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (_input: RequestInfo | URL, _init?: RequestInit) =>
    new Response(JSON.stringify({ success: true, data: { thumbnail: preview } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;

  return () => {
    globalThis.fetch = originalFetch;
  };
}

test('the dashboard shows a placeholder for a card whose preview has not arrived yet', () => {
  const markup = renderCard();

  assert.ok(
    markup.includes('board-card-thumbnail-placeholder'),
    'a card whose preview has not arrived must show the placeholder',
  );
  assert.ok(!markup.includes('<img'), 'a card whose preview has not arrived must show no image');
});

test('the dashboard shows the preview once it has arrived', async () => {
  const restore = stubPreview(PREVIEW);

  try {
    await boardThumbnailCache.load('board-1');

    const markup = renderCard();

    assert.ok(
      markup.includes('data:image/svg+xml;utf8,'),
      'a preview stored as raw SVG must be handed to the browser as an SVG image',
    );
    assert.ok(
      markup.includes(encodeURIComponent(PREVIEW)),
      'the image must carry the stored preview',
    );
  } finally {
    restore();
    boardThumbnailCache.clear();
  }
});

test('the dashboard shows a placeholder for a board without a preview', async () => {
  const restore = stubPreview(null);

  try {
    await boardThumbnailCache.load('board-2');

    const markup = renderCard('board-2');

    assert.ok(
      markup.includes('board-card-thumbnail-placeholder'),
      'a board without a preview must show the placeholder',
    );
    assert.ok(!markup.includes('<img'), 'a board without a preview must show no image');
  } finally {
    restore();
    boardThumbnailCache.clear();
  }
});

test('the card shows the placeholder until a preview is handed to it', () => {
  const placeholder = renderToStaticMarkup(
    React.createElement(BoardThumbnail, { source: null, alt: 'Preview Board preview' }),
  );

  assert.ok(placeholder.includes('board-card-thumbnail-placeholder'));
  assert.ok(!placeholder.includes('<img'));

  const image = renderToStaticMarkup(
    React.createElement(BoardThumbnail, {
      source: toThumbnailImageSource(PREVIEW),
      alt: 'Preview Board preview',
    }),
  );

  assert.ok(image.includes('<img'));
  assert.ok(image.includes(encodeURIComponent(PREVIEW)));
});

test('a preview stored as a data URL is displayed as it stands', () => {
  const legacy =
    'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%3E';

  assert.equal(toThumbnailImageSource(legacy), legacy);

  const markup = renderToStaticMarkup(
    React.createElement(BoardThumbnail, { source: legacy, alt: 'Preview Board preview' }),
  );

  assert.ok(markup.includes(legacy), 'a stored data URL must be used as it stands');
});
