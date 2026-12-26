import { useEffect, useLayoutEffect, useRef, useState } from 'react';

export interface SearchableSelectOption<T extends string | number = number> {
  value: T;
  label: string;
  sublabel?: string;
}

// A type-to-filter dropdown, near-drop-in for a native <select value=... onChange=...>: pass
// `options` (value/label/sublabel), `value` (0 or '' means "nothing selected"), and `onChange`.
// Used for the master-data pickers that get long (Raw Material, Product, Customer, HSN Code) -
// plain <select>s stay in place everywhere else (short, fixed lists don't need this).
//
// Generic over T so it also works for free-text string fields (e.g. Color) via `allowFreeText`,
// not just numeric master-data ids - see that prop's doc below.
export function SearchableSelect<T extends string | number = number>({
  id,
  value,
  onChange,
  options,
  placeholder = 'Select...',
  disabled,
  style,
  recentValues,
  allowFreeText,
}: {
  id?: string;
  value: T | '';
  onChange: (value: T | '') => void;
  options: SearchableSelectOption<T>[];
  placeholder?: string;
  disabled?: boolean;
  style?: React.CSSProperties;
  // Most-recent-first ids (see useRecentItems) - pinned at the top, under a "Recent" label,
  // only while the query is empty (typing searches everything, recency stops mattering).
  recentValues?: T[];
  // When true, this isn't a strict "pick from the list" selector - closing the dropdown
  // (click-outside or blur) with unsaved typed text commits that raw text as the value
  // instead of discarding it (the default, correct behavior for id-pickers that must
  // resolve to a real master row). Escape still discards, even in this mode - that's the
  // one explicit "cancel" gesture. Only meaningful for string-valued T (e.g. Color).
  allowFreeText?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [moved, setMoved] = useState<number | null>(null); // the row gone to by arrow key, mouse or typing
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const showRow = useRef(false); // scroll to the highlighted row - not when the mouse went there

  const selected = options.find((o) => o.value === value);
  const trimmedQuery = query.trim();
  const searched = trimmedQuery
    ? options.filter((o) => `${o.label} ${o.sublabel ?? ''}`.toLowerCase().includes(trimmedQuery.toLowerCase()))
    : options;
  const recentOptions = !trimmedQuery && recentValues?.length
    ? (recentValues.map((id) => options.find((o) => o.value === id)).filter(Boolean) as SearchableSelectOption<T>[])
    : [];
  const recentIds = new Set(recentOptions.map((o) => o.value));
  const otherOptions = searched.filter((o) => !recentIds.has(o.value));
  const filtered = [...recentOptions, ...otherOptions]; // one ordered list, drives keyboard highlight index
  // Starts on the row already chosen (on none, if that isn't in the list), so that Enter can't swap it for
  // the first one. An empty box starts on the first row.
  const highlighted = moved ?? (value ? filtered.findIndex((o) => o.value === value) : 0);

  useLayoutEffect(() => {
    const menu = menuRef.current;
    const row = menu?.querySelector<HTMLElement>('.highlighted');
    if (!menu || !row || !showRow.current) return;
    showRow.current = false;
    if (row.offsetTop < menu.scrollTop) menu.scrollTop = row.offsetTop - 4;
    else if (row.offsetTop + row.offsetHeight > menu.scrollTop + menu.clientHeight) menu.scrollTop = row.offsetTop + row.offsetHeight - menu.clientHeight + 4;
  }, [open, highlighted]);

  function closeAndMaybeCommit() {
    if (allowFreeText && open && trimmedQuery) {
      onChange(trimmedQuery as T);
    }
    setOpen(false);
    setQuery('');
  }

  useEffect(() => {
    function onClickOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        closeAndMaybeCommit();
      }
    }
    document.addEventListener('mousedown', onClickOutside);
    return () => document.removeEventListener('mousedown', onClickOutside);
  });

  function openDropdown() {
    if (disabled) return;
    setOpen(true);
    setQuery('');
    moveTo(null);
  }

  function moveTo(row: number | null) {
    showRow.current = true;
    setMoved(row);
  }

  function close() {
    setOpen(false);
    setQuery('');
  }

  function choose(v: T | '') {
    onChange(v);
    close();
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'Enter') {
        e.preventDefault();
        openDropdown();
      }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      moveTo(Math.min(highlighted + 1, filtered.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      moveTo(Math.max(highlighted - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const opt = filtered[highlighted];
      if (opt ? opt.value === value : !trimmedQuery) {
        // Already chosen: leave it alone. Choosing a product again would put its standard yarn recipe back.
        close();
      } else if (opt) {
        choose(opt.value);
      } else if (allowFreeText) {
        choose(trimmedQuery as T);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      // Escape is the one explicit "cancel" gesture - discards typed text even in
      // allowFreeText mode, unlike blur/click-outside which commit it.
      setOpen(false);
      setQuery('');
      inputRef.current?.blur();
    }
  }

  const displayValue = open ? query : selected?.label ?? (allowFreeText && value !== '' ? String(value) : '');

  return (
    <div ref={containerRef} className="searchable-select" style={style}>
      <input
        id={id}
        ref={inputRef}
        type="text"
        role="combobox"
        aria-expanded={open}
        disabled={disabled}
        value={displayValue}
        placeholder={placeholder}
        onFocus={openDropdown}
        onClick={openDropdown}
        onBlur={closeAndMaybeCommit}
        onChange={(e) => {
          setQuery(e.target.value);
          moveTo(e.target.value.trim() ? 0 : null);
          if (!open) setOpen(true);
        }}
        onKeyDown={onKeyDown}
      />
      {open && (
        <div className="searchable-select-menu" role="listbox" ref={menuRef}>
          <div
            className="searchable-select-option muted"
            onMouseDown={(e) => {
              e.preventDefault();
              choose('');
            }}
          >
            {placeholder}
          </div>
          {filtered.length === 0 && <div className="searchable-select-option muted">{allowFreeText ? 'No matches - press Enter to use what you typed' : 'No matches'}</div>}
          {recentOptions.length > 0 && <div className="searchable-select-group-label">Recent</div>}
          {recentOptions.map((o, i) => (
            <div
              key={`recent-${o.value}`}
              role="option"
              aria-selected={o.value === value}
              className={`searchable-select-option ${i === highlighted ? 'highlighted' : ''} ${o.value === value ? 'selected' : ''}`}
              onMouseDown={(e) => {
                e.preventDefault();
                choose(o.value);
              }}
              onMouseMove={() => setMoved(i)}
            >
              {o.label}
              {o.sublabel && <span className="muted"> - {o.sublabel}</span>}
            </div>
          ))}
          {recentOptions.length > 0 && otherOptions.length > 0 && <div className="searchable-select-group-label">All</div>}
          {otherOptions.map((o, i) => {
            const idx = recentOptions.length + i;
            return (
              <div
                key={o.value}
                role="option"
                aria-selected={o.value === value}
                className={`searchable-select-option ${idx === highlighted ? 'highlighted' : ''} ${o.value === value ? 'selected' : ''}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  choose(o.value);
                }}
                onMouseMove={() => setMoved(idx)}
              >
                {o.label}
                {o.sublabel && <span className="muted"> - {o.sublabel}</span>}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
