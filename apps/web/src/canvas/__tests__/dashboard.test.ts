import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BoardSummary } from '@openboard/shared';
import { BoardCard, formatRelativeTime } from '../../components/BoardCard.js';
import { toThumbnailImageSource } from '../../components/boardThumbnail.js';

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
function renderCard(thumbnail?: string | null): string {
  const board: BoardSummary = {
    id: 'board-1',
    name: 'Preview Board',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    favorite: false,
    thumbnail,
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

test('the dashboard displays a preview stored as raw SVG', () => {
  const preview =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="blue" /></svg>';

  const markup = renderCard(preview);

  assert.ok(
    markup.includes('data:image/svg+xml;utf8,'),
    'a raw SVG preview must be handed to the browser as an SVG image',
  );
  assert.ok(
    markup.includes(encodeURIComponent(preview)),
    'the image must carry the stored preview',
  );
});

test('the dashboard shows a placeholder for a board without a preview', () => {
  const markup = renderCard(null);

  assert.ok(
    markup.includes('board-card-thumbnail-placeholder'),
    'a board without a preview must show the placeholder',
  );
  assert.ok(!markup.includes('<img'), 'a board without a preview must show no image');
});

test('a preview stored as a data URL is displayed as it stands', () => {
  const legacy =
    'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%3E';

  assert.equal(toThumbnailImageSource(legacy), legacy);

  const markup = renderCard(legacy);
  assert.ok(markup.includes(legacy), 'a stored data URL must be used as it stands');
});
