import React from 'react';
import { IconGrid } from './icons/Icons.js';

export interface BoardThumbnailProps {
  /** The image source of the preview, or null while it has not arrived. */
  readonly source: string | null;
  readonly alt: string;
}

/**
 * Renders the preview of a board, or the placeholder shown until it arrives.
 *
 * A board that has no preview keeps the placeholder: the card never breaks
 * over a preview that is missing.
 */
export const BoardThumbnail: React.FC<BoardThumbnailProps> = ({ source, alt }) => {
  if (source) {
    return <img src={source} alt={alt} className="board-card-thumbnail-img" loading="lazy" />;
  }

  return (
    <div className="board-card-thumbnail-placeholder">
      <div className="thumbnail-grid-lines" />
      <span className="thumbnail-placeholder-icon">
        <IconGrid size={24} />
      </span>
    </div>
  );
};
