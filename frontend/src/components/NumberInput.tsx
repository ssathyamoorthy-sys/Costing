import { useEffect, useRef, useState, type InputHTMLAttributes } from 'react';

const shown = (n: number) => (Number.isFinite(n) ? String(parseFloat(n.toPrecision(12))) : '');

/** A number box that can be emptied and retyped. Tying the box straight to a number turns an empty box
 * back into 0 at once, so "12" can't be cleared to type "8" without ending up with "08" or "80". Here the
 * box holds what was typed; leaving it empty counts as 0, and shows so on the way out. */
export function NumberInput({
  value,
  onChange,
  ...rest
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> & { value: number; onChange: (value: number) => void }) {
  const [text, setText] = useState(shown(value));
  const reported = useRef(value);

  useEffect(() => {
    if (value === reported.current) return; // our own change coming back
    reported.current = value;
    setText(shown(value));
  }, [value]);

  return (
    <input
      step="any"
      {...rest}
      type="number"
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const n = e.target.value === '' ? 0 : Number(e.target.value);
        reported.current = n;
        onChange(n);
      }}
      onBlur={(e) => {
        setText(shown(value));
        rest.onBlur?.(e);
      }}
    />
  );
}
