import { useEffect } from 'react';
import { APP_NAME } from '../lib/appName';

/** Puts a record's own name on the browser tab. Pass null until it has loaded. */
export function useDocumentTitle(title: string | null) {
  useEffect(() => {
    if (title) document.title = `${title} - ${APP_NAME}`;
  }, [title]);
}
