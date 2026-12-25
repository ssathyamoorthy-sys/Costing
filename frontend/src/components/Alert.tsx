import type { ReactNode } from 'react';

export function Alert({ type, children }: { type: 'error' | 'warning' | 'success'; children: ReactNode }) {
  // Announced by a screen reader when it appears - errors straight away, the rest when it's next quiet.
  return (
    <div className={`alert ${type}`} role={type === 'error' ? 'alert' : 'status'}>
      {children}
    </div>
  );
}
