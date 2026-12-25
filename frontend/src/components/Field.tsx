import { Children, cloneElement, isValidElement, useId, type HTMLAttributes, type ReactElement } from 'react';
import { NumberInput } from './NumberInput';
import { SearchableSelect } from './SearchableSelect';

const CONTROLS: unknown[] = ['input', 'select', 'textarea', NumberInput, SearchableSelect];

/** A label with its box. Ties the two together, so clicking the label puts the cursor in the box and a
 * screen reader reads the name of the box it is in. */
export function Field({ children, className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  const id = useId();
  const parts = Children.toArray(children);
  const control = parts.find((c) => isValidElement(c) && CONTROLS.includes(c.type)) as ReactElement<{ id?: string }> | undefined;
  return (
    <div {...rest} className={`field${className ? ` ${className}` : ''}`}>
      {control
        ? parts.map((c) => {
            if (c === control) return cloneElement(control, { id: control.props.id ?? id });
            if (isValidElement(c) && c.type === 'label') return cloneElement(c as ReactElement<{ htmlFor?: string }>, { htmlFor: control.props.id ?? id });
            return c;
          })
        : children}
    </div>
  );
}
