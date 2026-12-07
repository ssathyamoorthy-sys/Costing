import { useEffect, useState } from 'react';
import { fetchObjectUrl } from '../api';

// A design photo. Pictures sit behind the login, so they're fetched with the auth header and shown
// from memory (see fetchObjectUrl); each one is only ever downloaded once per session.
export function DesignImage({
  designId,
  photoId,
  size = 'thumb',
  alt,
  className,
  style,
}: {
  designId: number;
  photoId: number | null | undefined;
  size?: 'thumb' | 'full';
  alt: string;
  className?: string;
  style?: React.CSSProperties;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setUrl(null);
    setFailed(false);
    if (!photoId) return;
    let cancelled = false;
    fetchObjectUrl(`/designs/${designId}/photos/${photoId}${size === 'thumb' ? '?size=thumb' : ''}`)
      .then((u) => !cancelled && setUrl(u))
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [designId, photoId, size]);

  if (!photoId || failed) {
    return (
      <div className={`photo-empty ${className ?? ''}`} style={style} role="img" aria-label={alt}>
        {failed ? 'Photo unavailable' : 'No photo'}
      </div>
    );
  }
  if (!url) return <div className={`photo-empty loading ${className ?? ''}`} style={style} aria-hidden />;
  return <img src={url} alt={alt} className={className} style={style} />;
}
