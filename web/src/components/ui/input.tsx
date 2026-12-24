import * as React from 'react';
import { Input as InputPrimitive } from '@base-ui/react/input';

import { cn } from '@/lib/utils';

function Input({ className, type, ...props }: React.ComponentProps<'input'>) {
  return (
    <InputPrimitive
      type={type}
      data-slot="input"
      className={cn(
        'h-11 w-full min-w-0 rounded-md border border-border-soft bg-transparent px-2.5 py-1 type-ui transition-colors file:inline-flex file:h-6 file:border-0 file:bg-transparent file:font-medium file:text-text placeholder:text-text-subtle focus-visible:border-accent disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-border-soft/50 disabled:opacity-50 aria-invalid:border-health-error aria-invalid:ring-3 aria-invalid:ring-health-error/20',
        className,
      )}
      {...props}
    />
  );
}

export { Input };
